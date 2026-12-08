import { Injectable } from '@nestjs/common';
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

export type AdminIntent = WindowIntent &
  (
    | { action?: 'reset_usage'; amount?: never }
    | { action: 'add_extra_requests'; amount: number }
  );

export type ResetOutcome = 'applied' | 'expired' | 'not_applied';

export type GrantOutcome = ResetOutcome | 'cap_exceeded';

export interface OperationRecord extends OperationIdentity {
  windowEnd: Date;
  createdAt: Date;
  resolvedAt: Date | null;
}

export type AdminOperation = OperationRecord &
  (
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

const columns = `
  operation_id AS "operationId", actor_id AS "actorId", target_id AS "targetId",
  action, amount, window_end AS "windowEnd", outcome, created_at AS "createdAt",
  resolved_at AS "resolvedAt"
`;

@Injectable()
export class AdminOperationStore {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async find(
    operationId: string,
    actorId?: string,
  ): Promise<AdminOperation | null> {
    const [row] = await this.database.query<AdminOperation[]>(
      `SELECT ${columns} FROM admin_operations WHERE operation_id = $1${actorId === undefined ? '' : ' AND actor_id = $2'}`,
      actorId === undefined ? [operationId] : [operationId, actorId],
    );
    return row ?? null;
  }

  async targetExists(targetId: string): Promise<boolean> {
    const [row] = await this.database.query<{ present: boolean }[]>(
      'SELECT EXISTS (SELECT 1 FROM accounts WHERE id = $1) AS present',
      [targetId],
    );
    return row.present;
  }

  async insert(intent: AdminIntent): Promise<AdminOperation | null> {
    const [row] = await this.database.query<AdminOperation[]>(
      `INSERT INTO admin_operations (operation_id, actor_id, target_id, action, window_end, amount)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (operation_id) DO NOTHING
       RETURNING ${columns}`,
      [
        intent.operationId,
        intent.actorId,
        intent.targetId,
        intent.action ?? 'reset_usage',
        intent.windowEnd,
        intent.amount ?? null,
      ],
    );
    return row ?? null;
  }

  async resolve(
    operationId: string,
    outcome: GrantOutcome,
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
    const recorded = row ?? (await this.find(operationId));
    if (recorded?.outcome !== outcome) {
      throw new Error('Admin operation outcome was not confirmed');
    }
    return recorded;
  }
}
