import { MigrationInterface, QueryRunner } from 'typeorm';

// Remove obsolete experience and digest opt-in columns after preserving the user row and all sent-digest history.
export class RemoveLegacyUserPreferences1796000400000 implements MigrationInterface {
  name = 'RemoveLegacyUserPreferences1796000400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Archive the retired values in the same transaction before dropping columns. This makes a
    // rollback restore the old product state without relying on an external database backup.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "legacy_user_preferences_archive" (
        "userId" uuid NOT NULL PRIMARY KEY,
        "level" character varying,
        "dailyDigestEnabled" boolean,
        "weeklyDigestEnabled" boolean,
        "archivedAt" TIMESTAMP NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'level')
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'dailyDigestEnabled')
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'weeklyDigestEnabled') THEN
          INSERT INTO "legacy_user_preferences_archive" ("userId", "level", "dailyDigestEnabled", "weeklyDigestEnabled")
          SELECT "id", "level"::text, "dailyDigestEnabled", "weeklyDigestEnabled" FROM "users"
          ON CONFLICT ("userId") DO UPDATE SET
            "level" = EXCLUDED."level",
            "dailyDigestEnabled" = EXCLUDED."dailyDigestEnabled",
            "weeklyDigestEnabled" = EXCLUDED."weeklyDigestEnabled",
            "archivedAt" = now();
        END IF;
      END $$
    `);
    // User identity, onboarding timestamps, and immutable digest rows remain untouched. The
    // conditional drops keep this migration safe for already-cut-over schemas.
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
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('public.legacy_user_preferences_archive') IS NOT NULL THEN
          UPDATE "users" user_row
          SET "level" = archive."level"::"public"."users_level_enum",
              "dailyDigestEnabled" = archive."dailyDigestEnabled",
              "weeklyDigestEnabled" = archive."weeklyDigestEnabled"
          FROM "legacy_user_preferences_archive" archive
          WHERE archive."userId" = user_row."id";
          DROP TABLE "legacy_user_preferences_archive";
        END IF;
      END $$
    `);
  }
}
