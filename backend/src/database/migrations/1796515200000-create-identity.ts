import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateIdentity1796515200000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE accounts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email varchar(254) NOT NULL UNIQUE,
        password_hash text NOT NULL,
        role varchar(5) NOT NULL,
        CONSTRAINT accounts_role_check CHECK (role IN ('admin', 'user'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE sessions (
        id varchar(43) PRIMARY KEY,
        user_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        expires_at timestamptz NOT NULL,
        last_active_at timestamptz NOT NULL,
        mfa text,
        metadata jsonb,
        CONSTRAINT sessions_account_fk FOREIGN KEY (user_id) REFERENCES accounts(id) ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      'CREATE INDEX sessions_user_id_idx ON sessions (user_id)',
    );
    await queryRunner.query(
      'CREATE INDEX sessions_expires_at_idx ON sessions (expires_at)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE sessions');
    await queryRunner.query('DROP TABLE accounts');
  }
}
