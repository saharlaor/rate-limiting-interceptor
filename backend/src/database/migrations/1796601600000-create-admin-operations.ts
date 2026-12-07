import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAdminOperations1796601600000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE admin_operations (
        operation_id uuid PRIMARY KEY,
        actor_id uuid NOT NULL REFERENCES accounts(id),
        target_id uuid NOT NULL REFERENCES accounts(id),
        action text NOT NULL CHECK (action IN ('reset_usage')),
        window_end timestamptz NOT NULL,
        outcome text NOT NULL DEFAULT 'pending'
          CHECK (outcome IN ('pending', 'applied', 'expired', 'not_applied')),
        created_at timestamptz NOT NULL DEFAULT now(),
        resolved_at timestamptz,
        CONSTRAINT admin_operations_window_hour CHECK (
          window_end = date_trunc('hour', window_end AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
        ),
        CONSTRAINT admin_operations_resolution CHECK (
          (outcome = 'pending') = (resolved_at IS NULL)
        )
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE admin_operations');
  }
}
