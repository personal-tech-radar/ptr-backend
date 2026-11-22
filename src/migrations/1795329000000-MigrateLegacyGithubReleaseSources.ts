import { MigrationInterface, QueryRunner } from 'typeorm';

/** Preserve legacy GitHub Release rows while disabling the retired source flow. */
export class MigrateLegacyGithubReleaseSources1795329000000 implements MigrationInterface {
  name = 'MigrateLegacyGithubReleaseSources1795329000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "sources"
      SET "type" = 'web', "enabled" = false, "status" = 'disabled'
      WHERE "type"::text = 'github_release'
    `);

    await queryRunner.query(`
      UPDATE "source_candidates"
      SET "status" = 'rejected',
          "rejectionCode" = 'unsupported_type',
          "validationError" = COALESCE("validationError", 'GitHub Releases are no longer supported')
      WHERE "expectedSourceType"::text = 'github_release'
         OR "detectedType"::text = 'github_release'
    `);

    await queryRunner.query(`
      UPDATE "source_candidates"
      SET "expectedSourceType" = 'web'
      WHERE "expectedSourceType"::text = 'github_release'
    `);

    await queryRunner.query(`
      UPDATE "source_candidates"
      SET "detectedType" = 'web'
      WHERE "detectedType"::text = 'github_release'
    `);
  }

  public async down(): Promise<void> {
    // The retired type is intentionally not restored; source and article data remain preserved.
  }
}
