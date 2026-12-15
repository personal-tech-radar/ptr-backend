import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGlobalContentClassification1798000400000 implements MigrationInterface {
  name = 'AddGlobalContentClassification1798000400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."article_analyses_contentclassification_enum" AS ENUM('discover', 'protect', 'both', 'rejected')`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD "contentClassification" "public"."article_analyses_contentclassification_enum" NULL`,
    );
    await queryRunner.query(`
      WITH legacy AS (
        SELECT
          aa."id",
          aa."preScreenIsRelevant",
          aa."fullAnalysisAt",
          aa."shouldIncludeInDailyDigest",
          aa."shouldIncludeInWeeklyDigest",
          aa."materialType",
          aa."releaseData",
          s."role" AS source_role,
          s."eligibleDirections",
          (
            s."eligibleDirections" @> '["protect"]'::jsonb
            AND EXISTS (
              SELECT 1
              FROM "article_technology_interests" ati
              JOIN "technology_interests" ti ON ti."id" = ati."technologyInterestId"
              WHERE ati."articleId" = aa."articleId"
                AND ti."kind" = 'technology'
                AND (
                  lower(ti."name") = lower(aa."affectedTechnology")
                  OR EXISTS (
                    SELECT 1
                    FROM jsonb_array_elements_text(ti."aliases") alias_name
                    WHERE lower(alias_name) = lower(aa."affectedTechnology")
                  )
                )
            )
            AND jsonb_typeof(aa."protectContent"->'evidence') = 'array'
            AND jsonb_array_length(aa."protectContent"->'evidence') > 0
          ) AS valid_protect
        FROM "article_analyses" aa
        JOIN "articles" a ON a."id" = aa."articleId"
        JOIN "sources" s ON s."id" = a."sourceId"
      )
      UPDATE "article_analyses" aa
      SET "contentClassification" = CASE
        WHEN legacy."preScreenIsRelevant" = false THEN 'rejected'::"public"."article_analyses_contentclassification_enum"
        WHEN legacy."fullAnalysisAt" IS NULL THEN NULL
        WHEN NOT (
          legacy."shouldIncludeInDailyDigest" = true
          OR legacy."shouldIncludeInWeeklyDigest" = true
        ) THEN 'rejected'::"public"."article_analyses_contentclassification_enum"
        WHEN legacy.valid_protect THEN 'protect'::"public"."article_analyses_contentclassification_enum"
        WHEN legacy."materialType" <> 'release_notes'
          AND legacy."releaseData" IS NULL
          THEN 'discover'::"public"."article_analyses_contentclassification_enum"
        ELSE 'rejected'::"public"."article_analyses_contentclassification_enum"
      END
      FROM legacy
      WHERE aa."id" = legacy."id"
    `);
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD CONSTRAINT "CHK_article_analyses_full_classification" CHECK ("fullAnalysisAt" IS NULL OR "contentClassification" IS NOT NULL)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "article_analyses" DROP CONSTRAINT "CHK_article_analyses_full_classification"`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN "contentClassification"`);
    await queryRunner.query(`DROP TYPE "public"."article_analyses_contentclassification_enum"`);
  }
}
