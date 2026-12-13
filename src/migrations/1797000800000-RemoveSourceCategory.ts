import { MigrationInterface, QueryRunner } from 'typeorm';

/** Removes the retired source taxonomy while leaving digest archive snapshots untouched. */
export class RemoveSourceCategory1797000800000 implements MigrationInterface {
  name = 'RemoveSourceCategory1797000800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sources" DROP COLUMN IF EXISTS "category"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."sources_category_enum"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."sources_category_enum" AS ENUM('backend_architecture_infra', 'engineering_deep_dives', 'node_typescript_nestjs', 'ai_engineering')`,
    );
    await queryRunner.query(
      `ALTER TABLE "sources" ADD "category" "public"."sources_category_enum" NOT NULL DEFAULT 'engineering_deep_dives'`,
    );
    await queryRunner.query(`ALTER TABLE "sources" ALTER COLUMN "category" DROP DEFAULT`);
  }
}
