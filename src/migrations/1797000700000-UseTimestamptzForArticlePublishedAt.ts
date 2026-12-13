import { MigrationInterface, QueryRunner } from 'typeorm';

export class UseTimestamptzForArticlePublishedAt1797000700000 implements MigrationInterface {
  name = 'UseTimestamptzForArticlePublishedAt1797000700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Existing values are UTC wall-clock values in the legacy timestamp column.
    await queryRunner.query(
      `ALTER TABLE "articles" ALTER COLUMN "publishedAt" TYPE TIMESTAMP WITH TIME ZONE USING "publishedAt" AT TIME ZONE 'UTC'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Preserve the UTC wall-clock representation when reverting to the legacy type.
    await queryRunner.query(
      `ALTER TABLE "articles" ALTER COLUMN "publishedAt" TYPE TIMESTAMP WITHOUT TIME ZONE USING "publishedAt" AT TIME ZONE 'UTC'`,
    );
  }
}
