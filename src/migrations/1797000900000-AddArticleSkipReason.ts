import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddArticleSkipReason1797000900000 implements MigrationInterface {
  name = 'AddArticleSkipReason1797000900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "articles" ADD "skipReason" character varying`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "articles" DROP COLUMN "skipReason"`);
  }
}
