import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddProtectEditorialPresentation1798000100000 implements MigrationInterface {
  name = 'AddProtectEditorialPresentation1798000100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "displayHeadline" text`);
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "affectedTechnology" character varying`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "protectContent" jsonb`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "protectContent"`);
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "affectedTechnology"`);
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "displayHeadline"`);
  }
}
