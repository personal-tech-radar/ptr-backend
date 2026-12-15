import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveLegacyAnalysisVetoes1798000600000 implements MigrationInterface {
  name = 'RemoveLegacyAnalysisVetoes1798000600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "isEnglish" boolean`);
    await queryRunner.query(
      `UPDATE "article_analyses" SET "isEnglish" = true WHERE "preScreenIsRelevant" = true`,
    );
    await queryRunner.query(
      `UPDATE "article_analyses" SET "isEnglish" = false WHERE "preScreenReason" = 'non_english'`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "preScreenIsRelevant"`);
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "preScreenReason"`);
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "preScreenAt"`);
    await queryRunner.query(
      `ALTER TABLE "article_analyses" DROP COLUMN "shouldIncludeInDailyDigest"`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" DROP COLUMN "shouldIncludeInWeeklyDigest"`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "evergreen"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "preScreenIsRelevant" boolean`);
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "preScreenReason" text`);
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "preScreenAt" TIMESTAMP`);
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "shouldIncludeInDailyDigest" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "shouldIncludeInWeeklyDigest" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "evergreen" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "isEnglish"`);
  }
}
