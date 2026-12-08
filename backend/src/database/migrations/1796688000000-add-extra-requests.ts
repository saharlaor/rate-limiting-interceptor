import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddExtraRequests1796688000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE admin_operations
        ADD COLUMN amount integer,
        DROP CONSTRAINT admin_operations_action_check,
        DROP CONSTRAINT admin_operations_outcome_check,
        ADD CONSTRAINT admin_operations_action_amount CHECK (
          (action = 'reset_usage' AND amount IS NULL AND outcome <> 'cap_exceeded')
          OR (action = 'add_extra_requests' AND amount IS NOT NULL AND amount BETWEEN 1 AND 1000000)
        ),
        ADD CONSTRAINT admin_operations_outcome_check CHECK (
          outcome IN ('pending', 'applied', 'expired', 'not_applied', 'cap_exceeded')
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Adding the original checks fails atomically if any grant audit rows exist.
    await queryRunner.query(`
      ALTER TABLE admin_operations
        ADD CONSTRAINT admin_operations_action_check CHECK (action IN ('reset_usage')),
        DROP CONSTRAINT admin_operations_outcome_check,
        ADD CONSTRAINT admin_operations_outcome_check CHECK (
          outcome IN ('pending', 'applied', 'expired', 'not_applied')
        ),
        DROP CONSTRAINT admin_operations_action_amount,
        DROP COLUMN amount
    `);
  }
}
