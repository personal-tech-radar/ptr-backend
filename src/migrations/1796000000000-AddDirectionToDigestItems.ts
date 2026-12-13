import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDirectionToDigestItems1796000000000 implements MigrationInterface {
  name = 'AddDirectionToDigestItems1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."digest_items_direction_enum" AS ENUM('discover', 'protect')`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_items" ADD "direction" "public"."digest_items_direction_enum"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "digest_items" DROP COLUMN "direction"`);
    await queryRunner.query(`DROP TYPE "public"."digest_items_direction_enum"`);
  }
}
