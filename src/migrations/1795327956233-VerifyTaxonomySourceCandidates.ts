import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerifyTaxonomySourceCandidates1795327956233 implements MigrationInterface {
  name = 'VerifyTaxonomySourceCandidates1795327956233';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "source_coverages" DROP CONSTRAINT "UQ_45639ddabaaecff95e657d99cb6"`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."sources_status_enum" RENAME TO "sources_status_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sources_status_enum" AS ENUM('candidate', 'active', 'degraded', 'disabled')`,
    );
    await queryRunner.query(`ALTER TABLE "sources" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(
      `ALTER TABLE "sources" ALTER COLUMN "status" TYPE "public"."sources_status_enum" USING "status"::"text"::"public"."sources_status_enum"`,
    );
    await queryRunner.query(`ALTER TABLE "sources" ALTER COLUMN "status" SET DEFAULT 'active'`);
    await queryRunner.query(`DROP TYPE "public"."sources_status_enum_old"`);
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_status_enum" RENAME TO "source_candidates_status_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_status_enum" AS ENUM('pending', 'verified', 'rejected', 'active')`,
    );
    await queryRunner.query(`ALTER TABLE "source_candidates" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "status" TYPE "public"."source_candidates_status_enum" USING "status"::"text"::"public"."source_candidates_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "status" SET DEFAULT 'pending'`,
    );
    await queryRunner.query(`DROP TYPE "public"."source_candidates_status_enum_old"`);
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_rejectioncode_enum" RENAME TO "source_candidates_rejectioncode_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_rejectioncode_enum" AS ENUM('invalid_url', 'inaccessible', 'unsupported_type', 'no_publications', 'extraction_failed', 'taxonomy_mismatch', 'stream_mismatch', 'duplicate', 'processing_failed', 'invalid_entry_point')`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "rejectionCode" TYPE "public"."source_candidates_rejectioncode_enum" USING "rejectionCode"::"text"::"public"."source_candidates_rejectioncode_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."source_candidates_rejectioncode_enum_old"`);
    await queryRunner.query(
      `ALTER TABLE "source_coverages" DROP CONSTRAINT "FK_3a1aa7fe2627dbb6ea9022ec610"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ALTER COLUMN "contentStreamId" DROP NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_source_coverages_taxonomy_with_stream" ON "source_coverages" ("sourceId", "technologyInterestId", "contentStreamId") WHERE "contentStreamId" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_source_coverages_taxonomy_without_stream" ON "source_coverages" ("sourceId", "technologyInterestId") WHERE "contentStreamId" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ADD CONSTRAINT "FK_3a1aa7fe2627dbb6ea9022ec610" FOREIGN KEY ("contentStreamId") REFERENCES "content_streams"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const taxonomyOnlyCoverage = (await queryRunner.query(
      `SELECT COUNT(*)::int AS count FROM "source_coverages" WHERE "contentStreamId" IS NULL`,
    )) as unknown as Array<{ count: number | string }>;
    if (Number(taxonomyOnlyCoverage[0]?.count ?? 0) > 0) {
      throw new Error(
        'Cannot safely revert VerifyTaxonomySourceCandidates while taxonomy-only source coverage exists; archive or migrate those rows before retrying.',
      );
    }
    await queryRunner.query(
      `ALTER TABLE "source_coverages" DROP CONSTRAINT "FK_3a1aa7fe2627dbb6ea9022ec610"`,
    );
    await queryRunner.query(`DROP INDEX "public"."UQ_source_coverages_taxonomy_without_stream"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_source_coverages_taxonomy_with_stream"`);
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ALTER COLUMN "contentStreamId" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ADD CONSTRAINT "FK_3a1aa7fe2627dbb6ea9022ec610" FOREIGN KEY ("contentStreamId") REFERENCES "content_streams"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `UPDATE "source_candidates" SET "rejectionCode" = 'processing_failed' WHERE "rejectionCode" = 'invalid_entry_point'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_rejectioncode_enum_old" AS ENUM('invalid_url', 'inaccessible', 'unsupported_type', 'no_publications', 'extraction_failed', 'taxonomy_mismatch', 'stream_mismatch', 'duplicate', 'processing_failed')`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "rejectionCode" TYPE "public"."source_candidates_rejectioncode_enum_old" USING "rejectionCode"::"text"::"public"."source_candidates_rejectioncode_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."source_candidates_rejectioncode_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_rejectioncode_enum_old" RENAME TO "source_candidates_rejectioncode_enum"`,
    );
    await queryRunner.query(
      `UPDATE "source_candidates" SET "status" = 'pending' WHERE "status" = 'verified'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_candidates_status_enum_old" AS ENUM('pending', 'rejected', 'active')`,
    );
    await queryRunner.query(`ALTER TABLE "source_candidates" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "status" TYPE "public"."source_candidates_status_enum_old" USING "status"::"text"::"public"."source_candidates_status_enum_old"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ALTER COLUMN "status" SET DEFAULT 'pending'`,
    );
    await queryRunner.query(`DROP TYPE "public"."source_candidates_status_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."source_candidates_status_enum_old" RENAME TO "source_candidates_status_enum"`,
    );
    await queryRunner.query(
      `UPDATE "sources" SET "status" = 'disabled' WHERE "status" = 'candidate'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sources_status_enum_old" AS ENUM('active', 'degraded', 'disabled')`,
    );
    await queryRunner.query(`ALTER TABLE "sources" ALTER COLUMN "status" DROP DEFAULT`);
    await queryRunner.query(
      `ALTER TABLE "sources" ALTER COLUMN "status" TYPE "public"."sources_status_enum_old" USING "status"::"text"::"public"."sources_status_enum_old"`,
    );
    await queryRunner.query(`ALTER TABLE "sources" ALTER COLUMN "status" SET DEFAULT 'active'`);
    await queryRunner.query(`DROP TYPE "public"."sources_status_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."sources_status_enum_old" RENAME TO "sources_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ADD CONSTRAINT "UQ_45639ddabaaecff95e657d99cb6" UNIQUE ("sourceId", "technologyInterestId", "contentStreamId")`,
    );
  }
}
