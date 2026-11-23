import { MigrationInterface, QueryRunner } from 'typeorm';

// Remove obsolete experience and digest opt-in columns after preserving the user row and all sent-digest history.
export class RemoveLegacyUserPreferences1796000400000 implements MigrationInterface {
  name = 'RemoveLegacyUserPreferences1796000400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // These columns are nullable/boolean preferences only; user identity, onboarding timestamps,
    // and immutable digest rows remain untouched. The conditional drops keep the migration safe
    // for databases created from an already-cut-over schema.
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "level"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "dailyDigestEnabled"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "weeklyDigestEnabled"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."users_level_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$ BEGIN CREATE TYPE "public"."users_level_enum" AS ENUM('junior','middle','senior'); EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "level" "public"."users_level_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "dailyDigestEnabled" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "weeklyDigestEnabled" boolean NOT NULL DEFAULT false`,
    );
  }
}
