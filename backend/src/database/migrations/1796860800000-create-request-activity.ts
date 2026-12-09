import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRequestActivity1796860800000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE quota_request_activity (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        occurred_at timestamptz(3) NOT NULL,
        outcome text NOT NULL CHECK (outcome IN ('admitted', 'rejected', 'bypassed')),
        method text NOT NULL CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER')),
        route_template varchar(120)
      );
      CREATE INDEX quota_activity_time_idx ON quota_request_activity (occurred_at, id);
      CREATE INDEX quota_activity_account_time_idx ON quota_request_activity (account_id, occurred_at DESC, id DESC);
      CREATE INDEX quota_activity_rejected_time_idx ON quota_request_activity (occurred_at) WHERE outcome = 'rejected';
      CREATE INDEX admin_operations_confirmed_reset_idx ON admin_operations (target_id, resolved_at DESC)
        WHERE action = 'reset_usage' AND outcome = 'applied';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX admin_operations_confirmed_reset_idx;
      DROP TABLE quota_request_activity;
    `);
  }
}
