import type { PolicyIntent, PolicyWrite } from '../rate-limit/quota-policy.js';
import { QuotaNotifications } from '../live/quota-notifications.js';
import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

interface OperationIdentity {
  operationId: string;
  actorId: string;
  targetId: string;
}

interface WindowIntent extends OperationIdentity {
  readonly windowEnd: string;
}

export type GrantIntent = WindowIntent & { amount: number };

export type WindowOperationIntent = WindowIntent &
  (
    | { action?: 'reset_usage'; amount?: never }
    | { action: 'add_extra_requests'; amount: number }
  );

export type AdminIntent = WindowOperationIntent | PolicyIntent;

export type ResetOutcome = 'applied' | 'expired' | 'not_applied';

export type GrantOutcome = ResetOutcome | 'cap_exceeded';
export type OperationOutcome = GrantOutcome | 'superseded';

export interface OperationRecord extends OperationIdentity {
  createdAt: Date;
  resolvedAt: Date | null;
}

export type WindowOperation = OperationRecord & { windowEnd: Date } & (
    | {
        action: 'reset_usage';
        amount?: null;
        outcome: 'pending' | ResetOutcome;
      }
    | {
        action: 'add_extra_requests';
        amount: number;
        outcome: 'pending' | GrantOutcome;
      }
  );

export type PolicyOperation = OperationRecord &
  PolicyWrite & {
    outcome: 'pending' | ResetOutcome | 'superseded' | 'closed';
  };

export type AdminOperation = WindowOperation | PolicyOperation;

const columns = `
  operation_id AS "operationId", actor_id AS "actorId", target_id AS "targetId",
  action, amount, window_end AS "windowEnd", outcome, created_at AS "createdAt",
  resolved_at AS "resolvedAt", base_limit AS "baseLimit", pause_intent AS "pause",
  expected_version AS "expectedVersion", paused_until AS "pausedUntil", lpad(policy_version::text, 19, '0') AS "policyVersion"
`;

function decode(row: AdminOperation): AdminOperation {
  if (row.action === 'reset_usage' || row.action === 'add_extra_requests') {
    const {
      expectedVersion: _expected,
      baseLimit: _base,
      pause: _pause,
      pausedUntil: _until,
      policyVersion: _version,
      ...operation
    } = row as WindowOperation & {
      expectedVersion: null;
      baseLimit: null;
      pause: null;
      pausedUntil: null;
      policyVersion: null;
    };
    return operation;
  }
  const {
    windowEnd: _window,
    amount: _amount,
    baseLimit,
    pause,
    ...operation
  } = row as PolicyOperation & { windowEnd: null; amount: null };
  return {
    ...operation,
    ...(baseLimit === null ? {} : { baseLimit }),
    ...(pause === null ? {} : { pause }),
  } as PolicyOperation;
}

@Injectable()
export class AdminOperationStore {
  constructor(
    @InjectDataSource() private readonly database: DataSource,
    @Optional() private readonly notifications?: QuotaNotifications,
  ) {}

  async find(
    operationId: string,
    actorId?: string,
  ): Promise<AdminOperation | null> {
    const [row] = await this.database.query<AdminOperation[]>(
      `SELECT ${columns} FROM admin_operations WHERE operation_id = $1${actorId === undefined ? '' : ' AND actor_id = $2'}`,
      actorId === undefined ? [operationId] : [operationId, actorId],
    );
    return row ? decode(row) : null;
  }

  async targetExists(targetId: string): Promise<boolean> {
    const [row] = await this.database.query<{ present: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM accounts WHERE id = $1) AS present',
      [targetId],
    );
    return row.present;
  }

  async insert(
    intent:
      | WindowOperationIntent
      | (PolicyIntent & { pausedUntil: Date | null; close?: true }),
  ): Promise<AdminOperation | null> {
    const [row] = await this.database.query<AdminOperation[]>(
      `INSERT INTO admin_operations (operation_id, actor_id, target_id, action, window_end, amount, policy_version, base_limit, pause_intent, paused_until, expected_version, outcome, resolved_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6, CASE WHEN $5::timestamptz IS NULL THEN nextval('admin_policy_version') END, $7, $8, $9, $10, CASE WHEN $11::boolean THEN 'closed' ELSE 'pending' END, CASE WHEN $11::boolean THEN now() END)
       ON CONFLICT (operation_id) DO NOTHING
       RETURNING ${columns}`,
      [
        intent.operationId,
        intent.actorId,
        intent.targetId,
        intent.action ?? 'reset_usage',
        'windowEnd' in intent ? intent.windowEnd : null,
        'windowEnd' in intent ? (intent.amount ?? null) : null,
        'windowEnd' in intent ? null : (intent.baseLimit ?? null),
        'windowEnd' in intent ? null : (intent.pause ?? null),
        'pausedUntil' in intent ? intent.pausedUntil : null,
        'expectedVersion' in intent ? intent.expectedVersion : null,
        'close' in intent,
      ],
    );
    return row ? decode(row) : null;
  }

  async latestRestorablePolicy(
    targetId: string,
    base: boolean,
  ): Promise<PolicyOperation | null> {
    const [row] = await this.database.query<PolicyOperation[]>(
      `SELECT ${columns} FROM admin_operations
       WHERE target_id = $1 AND (action = 'set_base_limit') = $2
         AND policy_version IS NOT NULL AND outcome IN ('pending', 'applied')
       ORDER BY policy_version DESC LIMIT 1`,
      [targetId, base],
    );
    return row ? (decode(row) as PolicyOperation) : null;
  }

  async policyRestorePage(
    after: string | null,
    limit: number,
  ): Promise<PolicyOperation[]> {
    const rows = await this.database.query<PolicyOperation[]>(
      `SELECT ${columns}
       FROM (
         SELECT DISTINCT ON (target_id, (action = 'set_base_limit')) *
         FROM admin_operations
         WHERE policy_version IS NOT NULL AND outcome IN ('pending', 'applied')
           AND ($1::uuid IS NULL OR target_id > $1)
         ORDER BY target_id, (action = 'set_base_limit'), policy_version DESC
       ) AS latest
       ORDER BY target_id
       FETCH FIRST $2 ROWS WITH TIES`,
      [after, limit],
    );
    return rows.map((row) => decode(row) as PolicyOperation);
  }

  async resolve(
    operationId: string,
    outcome: OperationOutcome,
  ): Promise<AdminOperation> {
    // The guarded update makes retries safe after an ambiguous SQL response.
    // The CTE also makes TypeORM return SELECT rows consistently.
    const [row] = await this.database.query<AdminOperation[]>(
      `WITH resolved AS (
         UPDATE admin_operations SET outcome = $2, resolved_at = now()
         WHERE operation_id = $1 AND outcome = 'pending'
         RETURNING *
       )
       SELECT ${columns} FROM resolved`,
      [operationId, outcome],
    );
    const recorded = row ? decode(row) : await this.find(operationId);
    if (recorded?.outcome !== outcome) {
      throw new Error('Admin operation outcome was not confirmed');
    }
    if (row && outcome === 'applied') this.notifications?.publish();
    return recorded;
  }
}
