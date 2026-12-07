import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

const readinessTimeoutMs = 1_000;

@Injectable()
export class IdentityReadinessService {
  private pendingProbe?: Promise<boolean>;

  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async isReady(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Share a probe across requests so a stalled database cannot queue
      // another query on every health check.
      this.pendingProbe ??= this.checkSchema().finally(() => {
        this.pendingProbe = undefined;
      });
      return await Promise.race([
        this.pendingProbe,
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), readinessTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async checkSchema(): Promise<boolean> {
    try {
      // Resolve all mapped columns without reading account or session rows.
      const [result] = await this.database.query<[{ writable: boolean }]>(`
        SELECT
          (SELECT ROW(id, email, password_hash, role) FROM accounts LIMIT 0),
          (SELECT ROW(id, user_id, created_at, expires_at, last_active_at, mfa, metadata)
             FROM sessions LIMIT 0),
          current_setting('transaction_read_only') = 'off'
            AND has_table_privilege('sessions', 'INSERT')
            AND has_table_privilege('sessions', 'UPDATE')
            AND has_table_privilege('sessions', 'DELETE') AS writable
      `);
      return result?.writable === true;
    } catch {
      return false;
    }
  }
}
