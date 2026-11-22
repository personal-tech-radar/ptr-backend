import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGithubReleaseCandidateType1795329000000 implements MigrationInterface {
  name = 'AddGithubReleaseCandidateType1795329000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_detectedtype_enum" ADD VALUE IF NOT EXISTS 'github_release'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_detectedtype_enum_old" AS ENUM('rss', 'atom', 'web')`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "detectedType" TYPE "public"."source_candidates_detectedtype_enum_old" USING "detectedType"::text::"public"."source_candidates_detectedtype_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."source_candidates_detectedtype_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_detectedtype_enum_old" RENAME TO "source_candidates_detectedtype_enum"`,
    );
  }
}
