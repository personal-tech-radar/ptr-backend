import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDigestSubscription1798000700000 implements MigrationInterface {
  name = 'AddDigestSubscription1798000700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD "digestSubscribed" boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "digestSubscribed"`);
  }
}
