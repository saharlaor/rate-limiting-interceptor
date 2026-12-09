import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export const ACTIVITY_RANGES = {
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
};
export type ActivityRange = keyof typeof ACTIVITY_RANGES;
export const EVENT_CAP = 100_000;
export const ACTIVE_ACCOUNT_CAP = 200;

export interface DecisionActivity {
  accountId: string;
  occurredAt: Date;
  outcome: 'admitted' | 'rejected' | 'bypassed';
  method: string;
  routeTemplate: string | null;
}

export type HistoryEvent = Omit<DecisionActivity, 'accountId'> & { id: string };

@Injectable()
export class RequestActivityStore {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async insert(event: DecisionActivity) {
    await this.database.query(
      `INSERT INTO quota_request_activity (account_id, occurred_at, outcome, method, route_template)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        event.accountId,
        event.occurredAt,
        event.outcome,
        event.method,
        event.routeTemplate,
      ],
    );
  }

  async latest(accountIds: string[], sampledAt: number) {
    if (accountIds.length === 0) return new Map<string, Date>();
    const rows = await this.database.query<{ id: string; occurredAt: Date }[]>(
      `SELECT accounts.id, activity.occurred_at AS "occurredAt"
       FROM unnest($1::uuid[]) AS accounts(id)
       CROSS JOIN LATERAL (
         SELECT occurred_at FROM quota_request_activity
         WHERE account_id = accounts.id AND occurred_at BETWEEN $2 AND $3
         ORDER BY occurred_at DESC, id DESC LIMIT 1
       ) activity`,
      [
        accountIds,
        new Date(sampledAt - ACTIVITY_RANGES.week),
        new Date(sampledAt),
      ],
    );
    return new Map(rows.map(({ id, occurredAt }) => [id, occurredAt]));
  }

  async history(
    accountId: string,
    sampledAt: number,
    range: ActivityRange,
    limit: number,
    after?: string,
  ) {
    const [time, id] = after?.split('/') ?? [];
    const rows = await this.database.query<HistoryEvent[]>(
      `SELECT id, occurred_at AS "occurredAt", outcome, method, route_template AS "routeTemplate"
       FROM quota_request_activity
       WHERE account_id = $1 AND occurred_at BETWEEN $2 AND $3
         AND (occurred_at, id) < ($4::timestamptz, $5::uuid)
       ORDER BY occurred_at DESC, id DESC LIMIT $6`,
      [
        accountId,
        new Date(sampledAt - ACTIVITY_RANGES[range]),
        new Date(sampledAt),
        time ?? 'infinity',
        id ?? 'ffffffff-ffff-ffff-ffff-ffffffffffff',
        limit + 1,
      ],
    );
    const events = rows.slice(0, limit);
    const last = events.at(-1);
    return {
      events,
      nextCursor:
        last && rows.length > limit
          ? last.occurredAt.toISOString() + '/' + last.id
          : null,
    };
  }

  async lastReset(accountId: string) {
    const [row] = await this.database.query<
      { confirmedAt: Date; windowEnd: Date }[]
    >(
      `SELECT resolved_at AS "confirmedAt", window_end AS "windowEnd"
       FROM admin_operations
       WHERE target_id = $1 AND action = 'reset_usage' AND outcome = 'applied'
       ORDER BY resolved_at DESC LIMIT 1`,
      [accountId],
    );
    return row ?? null;
  }

  async analytics(sampledAt: number, windowEnd: number) {
    const utcDay =
      Math.floor(sampledAt / ACTIVITY_RANGES.day) * ACTIVITY_RANGES.day;
    const [result] = await this.database.query<
      {
        totalRegistered: number;
        rejected: number;
        hourEvents: number;
        activeIds: string[];
        topUsers: { id: string; requests: number }[];
      }[]
    >(
      `
      WITH recent AS MATERIALIZED (
        SELECT account_id, outcome FROM quota_request_activity
        WHERE occurred_at BETWEEN $1 AND $2
        LIMIT ${EVENT_CAP + 1}
      ), grouped AS (
        SELECT account_id AS id, count(*) FILTER (WHERE outcome <> 'rejected')::integer AS requests
        FROM recent GROUP BY account_id
      )
      SELECT
        (SELECT count(*)::float8 FROM accounts) AS "totalRegistered",
        (SELECT count(*)::int FROM (
          SELECT 1 FROM quota_request_activity
          WHERE outcome = 'rejected' AND occurred_at BETWEEN $3 AND $2
          LIMIT ${EVENT_CAP + 1}
        ) AS rejected) AS rejected,
        (SELECT count(*)::int FROM recent) AS "hourEvents",
        ARRAY(SELECT id FROM grouped ORDER BY id LIMIT ${ACTIVE_ACCOUNT_CAP + 1}) AS "activeIds",
        COALESCE((SELECT json_agg(top_users ORDER BY requests DESC, id) FROM (
          SELECT id, requests FROM grouped WHERE requests > 0 ORDER BY requests DESC, id LIMIT 10
        ) AS top_users), '[]'::json) AS "topUsers"
    `,
      [
        new Date(windowEnd - ACTIVITY_RANGES.hour),
        new Date(sampledAt),
        new Date(utcDay),
      ],
    );
    return result;
  }

  async prune(cutoff: Date) {
    const [result] = await this.database.query<{ deleted: number }[]>(
      `
      WITH expired AS (
        SELECT id FROM quota_request_activity WHERE occurred_at < $1
        ORDER BY occurred_at, id LIMIT 5000 FOR UPDATE SKIP LOCKED
      ), removed AS (
        DELETE FROM quota_request_activity USING expired
        WHERE quota_request_activity.id = expired.id RETURNING 1
      )
      SELECT count(*)::int AS deleted FROM removed
    `,
      [cutoff],
    );
    return result.deleted;
  }
}
