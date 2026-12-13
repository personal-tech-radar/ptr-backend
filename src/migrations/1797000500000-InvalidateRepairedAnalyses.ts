import { MigrationInterface, QueryRunner } from 'typeorm';

export class InvalidateRepairedAnalyses1797000500000 implements MigrationInterface {
  name = 'InvalidateRepairedAnalyses1797000500000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "invalidatedAt" TIMESTAMP`);
    // Stage-1 repair ran before this column existed. Mark those rows without rewriting any model
    // output so repaired content is withheld until a successful real-model reanalysis.
    await queryRunner.query(`UPDATE "article_analyses" analysis SET "invalidatedAt" = now() WHERE EXISTS (SELECT 1 FROM "articles" article WHERE article."id" = analysis."articleId" AND (article."contentExtractionConfig"->>'repairedAt') IS NOT NULL)`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "invalidatedAt"`);
  }
}
