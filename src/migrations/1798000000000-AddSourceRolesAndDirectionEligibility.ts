import { MigrationInterface, QueryRunner } from 'typeorm';

/** Adds role-aware source intake while preserving existing editorial sources. */
export class AddSourceRolesAndDirectionEligibility1798000000000 implements MigrationInterface {
  name = 'AddSourceRolesAndDirectionEligibility1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."sources_role_enum" AS ENUM('editorial', 'specialist', 'operational')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_role_enum" AS ENUM('editorial', 'specialist', 'operational')`,
    );
    await queryRunner.query(
      `ALTER TABLE "sources" ADD "role" "public"."sources_role_enum" NOT NULL DEFAULT 'editorial'`,
    );
    await queryRunner.query(
      `ALTER TABLE "sources" ADD "eligibleDirections" jsonb NOT NULL DEFAULT '["discover","protect"]'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sources_preferreddirection_enum" AS ENUM('discover', 'protect')`,
    );
    await queryRunner.query(
      `ALTER TABLE "sources" ADD "preferredDirection" "public"."sources_preferreddirection_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ADD "role" "public"."source_candidates_role_enum" NOT NULL DEFAULT 'editorial'`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ADD "eligibleDirections" jsonb NOT NULL DEFAULT '["discover","protect"]'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_preferreddirection_enum" AS ENUM('discover', 'protect')`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ADD "preferredDirection" "public"."source_candidates_preferreddirection_enum"`,
    );

    await queryRunner.query(`
      UPDATE "sources"
      SET "role" = 'operational', "eligibleDirections" = '["protect"]'
      WHERE lower("url") ~ 'github\\.com/[^/]+/[^/]+/releases(?:\\.atom)?'
         OR lower("url") ~ '/(?:security/advisories|security-advisories|advisories|vulnerabilities)(/|$)'
    `);
    await queryRunner.query(`
      UPDATE "sources"
      SET "preferredDirection" = 'protect'
      WHERE "role" IN ('specialist', 'operational')
    `);
    await queryRunner.query(`
      UPDATE "source_candidates"
      SET "preferredDirection" = 'protect'
      WHERE "role" IN ('specialist', 'operational')
    `);
    await queryRunner.query(`
      UPDATE "source_candidates"
      SET "role" = 'operational', "eligibleDirections" = '["protect"]'
      WHERE lower("normalizedUrl") ~ 'github\\.com/[^/]+/[^/]+/releases(?:\\.atom)?'
         OR lower("normalizedUrl") ~ '/(?:security/advisories|security-advisories|advisories|vulnerabilities)(/|$)'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "source_candidates" DROP COLUMN "eligibleDirections"`);
    await queryRunner.query(`ALTER TABLE "source_candidates" DROP COLUMN "preferredDirection"`);
    await queryRunner.query(`ALTER TABLE "source_candidates" DROP COLUMN "role"`);
    await queryRunner.query(`ALTER TABLE "sources" DROP COLUMN "eligibleDirections"`);
    await queryRunner.query(`ALTER TABLE "sources" DROP COLUMN "preferredDirection"`);
    await queryRunner.query(`ALTER TABLE "sources" DROP COLUMN "role"`);
    await queryRunner.query(`DROP TYPE "public"."source_candidates_role_enum"`);
    await queryRunner.query(`DROP TYPE "public"."source_candidates_preferreddirection_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sources_role_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sources_preferreddirection_enum"`);
  }
}
