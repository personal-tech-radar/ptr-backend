import { MigrationInterface, QueryRunner } from 'typeorm';

export class PersistSourcePromotionEvidence1796000300000 implements MigrationInterface {
  name = 'PersistSourcePromotionEvidence1796000300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."sources_maturity_enum" AS ENUM('candidate', 'active')`,
    );
    await queryRunner.query(
      `ALTER TABLE "sources" ADD "maturity" "public"."sources_maturity_enum" NOT NULL DEFAULT 'active'`,
    );
    await queryRunner.query(
      `UPDATE "sources" SET "maturity" = 'candidate' WHERE "status" = 'candidate'`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_items" ADD "matchedTechnologyInterestIds" jsonb DEFAULT null`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_items" ADD "matchedInterestIds" jsonb DEFAULT null`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_promotion_evidence_provenance_enum" AS ENUM('scheduled_daily')`,
    );
    await queryRunner.query(
      `CREATE TABLE "source_promotion_evidence" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "sourceId" uuid NOT NULL, "articleId" uuid NOT NULL, "digestId" uuid NOT NULL, "provenance" "public"."source_promotion_evidence_provenance_enum" NOT NULL, "observedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_source_promotion_evidence_source_article" UNIQUE ("sourceId", "articleId"), CONSTRAINT "PK_source_promotion_evidence" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_source_promotion_evidence_source" ON "source_promotion_evidence" ("sourceId")`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."source_taxonomy_observations_provenance_enum" AS ENUM('scheduled_daily')`,
    );
    await queryRunner.query(
      `CREATE TABLE "source_taxonomy_observations" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "sourceId" uuid NOT NULL, "technologyInterestId" uuid NOT NULL, "firstDigestId" uuid NOT NULL, "observationCount" integer NOT NULL DEFAULT 1, "provenance" "public"."source_taxonomy_observations_provenance_enum" NOT NULL, "firstObservedAt" TIMESTAMP NOT NULL DEFAULT now(), "lastObservedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_source_taxonomy_observations_source_taxonomy" UNIQUE ("sourceId", "technologyInterestId"), CONSTRAINT "PK_source_taxonomy_observations" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_promotion_evidence" ADD CONSTRAINT "FK_source_promotion_evidence_source" FOREIGN KEY ("sourceId") REFERENCES "sources"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_promotion_evidence" ADD CONSTRAINT "FK_source_promotion_evidence_article" FOREIGN KEY ("articleId") REFERENCES "articles"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_promotion_evidence" ADD CONSTRAINT "FK_source_promotion_evidence_digest" FOREIGN KEY ("digestId") REFERENCES "digests"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_taxonomy_observations" ADD CONSTRAINT "FK_source_taxonomy_observations_source" FOREIGN KEY ("sourceId") REFERENCES "sources"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_taxonomy_observations" ADD CONSTRAINT "FK_source_taxonomy_observations_taxonomy" FOREIGN KEY ("technologyInterestId") REFERENCES "technology_interests"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_taxonomy_observations" ADD CONSTRAINT "FK_source_taxonomy_observations_digest" FOREIGN KEY ("firstDigestId") REFERENCES "digests"("id") ON DELETE CASCADE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "source_taxonomy_observations"`);
    await queryRunner.query(`DROP TYPE "public"."source_taxonomy_observations_provenance_enum"`);
    await queryRunner.query(`DROP TABLE "source_promotion_evidence"`);
    await queryRunner.query(`DROP TYPE "public"."source_promotion_evidence_provenance_enum"`);
    await queryRunner.query(`ALTER TABLE "digest_items" DROP COLUMN "matchedInterestIds"`);
    await queryRunner.query(
      `ALTER TABLE "digest_items" DROP COLUMN "matchedTechnologyInterestIds"`,
    );
    await queryRunner.query(`ALTER TABLE "sources" DROP COLUMN "maturity"`);
    await queryRunner.query(`DROP TYPE "public"."sources_maturity_enum"`);
  }
}
