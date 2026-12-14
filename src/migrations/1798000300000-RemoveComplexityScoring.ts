import { MigrationInterface, QueryRunner } from 'typeorm';

// Removes the retired article difficulty signal while preserving immutable sent-archive snapshots.
export class RemoveComplexityScoring1798000300000 implements MigrationInterface {
  name = 'RemoveComplexityScoring1798000300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "complexityLevel"`);
    await queryRunner.query(`DROP TYPE "public"."article_analyses_complexitylevel_enum"`);
    await queryRunner.query(
      `UPDATE "digest_items" SET "scoreBreakdown" = "scoreBreakdown" - 'complexityMatch' WHERE "scoreBreakdown" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."article_analyses_complexitylevel_enum" AS ENUM('beginner', 'intermediate', 'advanced')`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "complexityLevel" "public"."article_analyses_complexitylevel_enum"`,
    );
    await queryRunner.query(
      `UPDATE "digest_items" SET "scoreBreakdown" = jsonb_set(COALESCE("scoreBreakdown", '{}'::jsonb), '{complexityMatch}', '50'::jsonb) WHERE "scoreBreakdown" IS NOT NULL`,
    );
  }
}
