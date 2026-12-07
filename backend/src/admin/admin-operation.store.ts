import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

interface OperationIdentity {
  operationId: string;
  actorId: string;
  targetId: string;
}

export interface AdminIntent extends OperationIdentity {
  readonly windowEnd: string;
}

export type ResetOutcome = 'applied' | 'expired' | 'not_applied';

export interface AdminOperation extends OperationIdentity {
  action: 'reset_usage';
  windowEnd: Date;
  outcome: 'pending' | ResetOutcome;
  createdAt: Date;
  resolvedAt: Date | null;
}

const columns = `
  operation_id AS "operationId", actor_id AS "actorId", target_id AS "targetId",
  action, window_end AS "windowEnd", outcome, created_at AS "createdAt",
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
      `INSERT INTO admin_operations (operation_id, actor_id, target_id, action, window_end)
       VALUES ($1, $2, $3, 'reset_usage', $4)
       ON CONFLICT (operation_id) DO NOTHING
       RETURNING ${columns}`,
      [intent.operationId, intent.actorId, intent.targetId, intent.windowEnd],
    );
    return row ?? null;
  }

  async resolve(
    operationId: string,
    outcome: ResetOutcome,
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
