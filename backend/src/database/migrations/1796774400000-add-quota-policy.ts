import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddQuotaPolicy1796774400000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE SEQUENCE admin_policy_version AS bigint;
      ALTER TABLE admin_operations
        ALTER COLUMN window_end DROP NOT NULL,
        ADD COLUMN policy_version bigint UNIQUE CHECK (policy_version > 0),
        ADD COLUMN expected_version text,
        ADD COLUMN base_limit integer,
        ADD COLUMN pause_intent jsonb,
        ADD COLUMN paused_until timestamptz,
        DROP CONSTRAINT admin_operations_action_amount,
        DROP CONSTRAINT admin_operations_outcome_check,
        ADD CONSTRAINT admin_operations_outcome_check CHECK (
          outcome IN ('pending', 'applied', 'expired', 'not_applied', 'cap_exceeded', 'superseded', 'closed')
        ),
        ADD CONSTRAINT admin_operations_payload_check CHECK ((
          CASE action
            WHEN 'reset_usage' THEN window_end IS NOT NULL AND amount IS NULL
              AND policy_version IS NULL AND expected_version IS NULL AND base_limit IS NULL AND pause_intent IS NULL
              AND paused_until IS NULL AND outcome NOT IN ('cap_exceeded', 'superseded', 'closed')
            WHEN 'add_extra_requests' THEN window_end IS NOT NULL AND amount BETWEEN 1 AND 1000000
              AND policy_version IS NULL AND expected_version IS NULL AND base_limit IS NULL AND pause_intent IS NULL
              AND paused_until IS NULL AND outcome NOT IN ('superseded', 'closed')
            ELSE window_end IS NULL AND amount IS NULL AND policy_version IS NOT NULL
              AND expected_version ~ '^[0-9]{19}$'
              AND expected_version <= '9223372036854775807'
              AND outcome <> 'cap_exceeded' AND CASE action
                WHEN 'set_base_limit' THEN base_limit BETWEEN 1 AND 1000000
                  AND pause_intent IS NULL AND paused_until IS NULL AND outcome <> 'expired'
                WHEN 'resume_throttling' THEN base_limit IS NULL
                  AND pause_intent IS NULL AND paused_until IS NULL AND outcome <> 'expired'
                WHEN 'pause_throttling' THEN base_limit IS NULL
                  AND jsonb_typeof(pause_intent) = 'object' AND CASE pause_intent->>'mode'
                    WHEN 'indefinite' THEN pause_intent = '{"mode":"indefinite"}'::jsonb AND paused_until IS NULL AND outcome <> 'expired'
                    WHEN 'duration' THEN pause_intent - 'minutes' - 'sampledAt' = '{"mode":"duration"}'::jsonb
                      AND jsonb_typeof(pause_intent->'minutes') = 'number'
                      AND (pause_intent->>'minutes') ~ '^[1-9][0-9]{0,4}$'
                      AND (pause_intent->>'minutes')::numeric BETWEEN 1 AND 10080
                      AND jsonb_typeof(pause_intent->'sampledAt') = 'number'
                      AND (pause_intent->>'sampledAt') ~ '^[1-9][0-9]{0,14}$'
                      AND (pause_intent->>'sampledAt')::numeric <= 253402300799999 - 10080 * 60000
                      AND extract(epoch FROM paused_until) * 1000 =
                        (pause_intent->>'sampledAt')::numeric + (pause_intent->>'minutes')::numeric * 60000
                      AND paused_until IS NOT NULL AND isfinite(paused_until)
                    WHEN 'until' THEN pause_intent - 'until' = '{"mode":"until"}'::jsonb
                      AND jsonb_typeof(pause_intent->'until') = 'string'
                      AND paused_until = (pause_intent->>'until')::timestamptz
                      AND (pause_intent->>'until') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$'
                      AND paused_until BETWEEN '1970-01-01T00:00:00.002Z'::timestamptz
                        AND '9999-12-31T23:59:59.999Z'::timestamptz
                      AND to_char(paused_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') = pause_intent->>'until'
                      AND paused_until IS NOT NULL AND isfinite(paused_until)
                    ELSE false
                  END
                ELSE false
              END
          END
        ) IS TRUE);
      CREATE INDEX admin_operations_policy_restore_idx
        ON admin_operations (target_id, (action = 'set_base_limit'), policy_version DESC)
        WHERE policy_version IS NOT NULL AND outcome IN ('pending', 'applied');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Refuse rollback while any policy audit exists, including pending rows.
    await queryRunner.query(`
      ALTER TABLE admin_operations
        ALTER COLUMN window_end SET NOT NULL,
        DROP CONSTRAINT admin_operations_payload_check,
        DROP CONSTRAINT admin_operations_outcome_check,
        ADD CONSTRAINT admin_operations_action_amount CHECK (
          (action = 'reset_usage' AND amount IS NULL AND outcome <> 'cap_exceeded')
          OR (action = 'add_extra_requests' AND amount IS NOT NULL AND amount BETWEEN 1 AND 1000000)
        ),
        ADD CONSTRAINT admin_operations_outcome_check CHECK (
          outcome IN ('pending', 'applied', 'expired', 'not_applied', 'cap_exceeded')
        ),
        DROP COLUMN policy_version,
        DROP COLUMN expected_version,
        DROP COLUMN base_limit,
        DROP COLUMN pause_intent,
        DROP COLUMN paused_until;
      DROP SEQUENCE admin_policy_version;
    `);
  }
}
