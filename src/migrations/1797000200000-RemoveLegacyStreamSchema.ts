import { MigrationInterface, QueryRunner } from 'typeorm';

/** Retire live stream storage after sent digest history has been copied to digest_archives. */
export class RemoveLegacyStreamSchema1797000200000 implements MigrationInterface {
  name = 'RemoveLegacyStreamSchema1797000200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "legacy_stream_schema_archive" (
        "tableName" varchar NOT NULL,
        "rows" jsonb NOT NULL DEFAULT '[]'::jsonb,
        CONSTRAINT "PK_legacy_stream_schema_archive" PRIMARY KEY ("tableName")
      )
    `);
    for (const table of [
      'content_streams',
      'user_content_streams',
      'article_streams',
      'digest_stream_pages',
    ]) {
      await queryRunner.query(
        `
        INSERT INTO "legacy_stream_schema_archive" ("tableName", "rows")
        SELECT $1, COALESCE(jsonb_agg(to_jsonb(row_data)), '[]'::jsonb)
        FROM (SELECT * FROM "${table}") row_data
      `,
        [table],
      );
    }
    for (const [table, column] of [
      ['article_analyses', 'mainStreamId'],
      ['source_candidates', 'contentStreamId'],
      ['source_coverages', 'contentStreamId'],
      ['source_ingestion_attempts', 'streamIds'],
    ]) {
      await queryRunner.query(
        `
        INSERT INTO "legacy_stream_schema_archive" ("tableName", "rows")
        SELECT $1, COALESCE(jsonb_agg(jsonb_build_object('id', "id", 'value', "${column}")), '[]'::jsonb)
        FROM "${table}"
      `,
        [`${table}.${column}`],
      );
    }

    await queryRunner.query(
      `ALTER TABLE "article_analyses" DROP CONSTRAINT IF EXISTS "FK_47f6745efe92447ec614b885679"`,
    );
    await queryRunner.query(`ALTER TABLE "article_analyses" DROP COLUMN IF EXISTS "mainStreamId"`);
    await queryRunner.query(
      `ALTER TABLE "source_candidates" DROP CONSTRAINT IF EXISTS "FK_277d71a69fe3067976bfec9fa37"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" DROP COLUMN IF EXISTS "contentStreamId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" DROP CONSTRAINT IF EXISTS "FK_3a1aa7fe2627dbb6ea9022ec610"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_source_coverages_taxonomy_with_stream"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_source_coverages_taxonomy_without_stream"`);
    await queryRunner.query(
      `ALTER TABLE "source_coverages" DROP COLUMN IF EXISTS "contentStreamId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_ingestion_attempts" DROP COLUMN IF EXISTS "streamIds"`,
    );

    await queryRunner.query(`DROP TABLE "digest_stream_pages"`);
    await queryRunner.query(`DROP TABLE "article_streams"`);
    await queryRunner.query(`DROP TABLE "user_content_streams"`);
    await queryRunner.query(`DROP TABLE "content_streams"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "content_streams" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(), "key" varchar NOT NULL, "name" varchar NOT NULL,
        "description" varchar, "sortOrder" integer NOT NULL, "enabled" boolean NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_60c125572b2cc55744c002fb9c9" UNIQUE ("key"),
        CONSTRAINT "PK_d3a4f281cce03fe222db9ccf1d6" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "user_content_streams" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "contentStreamId" uuid NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_aa4b200716ef703cba102be6d61" UNIQUE ("userId", "contentStreamId"),
        CONSTRAINT "PK_bb15bb2320ac3f9ea28b0222a64" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "article_streams" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(), "articleId" uuid NOT NULL, "streamId" uuid NOT NULL,
        "isPrimary" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_d1201ca5fbfc25e93712d30f8ae" UNIQUE ("articleId", "streamId"),
        CONSTRAINT "PK_9cd2a79433f8c397e127b7a2836" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_article_streams_primary_per_article" ON "article_streams" ("articleId") WHERE "isPrimary" = true`,
    );
    await queryRunner.query(`
      CREATE TABLE "digest_stream_pages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(), "digestId" uuid NOT NULL, "streamId" uuid,
        "streamKey" varchar(120) NOT NULL DEFAULT '', "streamName" varchar(255) NOT NULL DEFAULT '',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_c30481f14f294a9064afd75368a" UNIQUE ("digestId", "streamId"),
        CONSTRAINT "PK_5836404eb7e504746f7a54c8246" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `ALTER TABLE "user_content_streams" ADD CONSTRAINT "FK_7f0c5ded11a71dddf67ea92084c" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_content_streams" ADD CONSTRAINT "FK_user_content_streams_stream" FOREIGN KEY ("contentStreamId") REFERENCES "content_streams"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_streams" ADD CONSTRAINT "FK_bf949682def25b63381730946f9" FOREIGN KEY ("articleId") REFERENCES "articles"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_streams" ADD CONSTRAINT "FK_0fecd7ebd0811a27f58173845ed" FOREIGN KEY ("streamId") REFERENCES "content_streams"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD CONSTRAINT "FK_digest_stream_page_digest" FOREIGN KEY ("digestId") REFERENCES "digests"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD CONSTRAINT "FK_digest_stream_page_stream" FOREIGN KEY ("streamId") REFERENCES "content_streams"("id") ON DELETE SET NULL`,
    );

    await queryRunner.query(`ALTER TABLE "article_analyses" ADD "mainStreamId" uuid`);
    await queryRunner.query(`ALTER TABLE "source_candidates" ADD "contentStreamId" uuid`);
    await queryRunner.query(`ALTER TABLE "source_coverages" ADD "contentStreamId" uuid`);
    await queryRunner.query(
      `ALTER TABLE "source_ingestion_attempts" ADD "streamIds" jsonb NOT NULL DEFAULT '[]'`,
    );
    await queryRunner.query(
      `ALTER TABLE "article_analyses" ADD CONSTRAINT "FK_47f6745efe92447ec614b885679" FOREIGN KEY ("mainStreamId") REFERENCES "content_streams"("id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_candidates" ADD CONSTRAINT "FK_277d71a69fe3067976bfec9fa37" FOREIGN KEY ("contentStreamId") REFERENCES "content_streams"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "source_coverages" ADD CONSTRAINT "FK_3a1aa7fe2627dbb6ea9022ec610" FOREIGN KEY ("contentStreamId") REFERENCES "content_streams"("id") ON DELETE CASCADE`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_source_coverages_taxonomy_with_stream" ON "source_coverages" ("sourceId", "technologyInterestId", "contentStreamId") WHERE "contentStreamId" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_source_coverages_taxonomy_without_stream" ON "source_coverages" ("sourceId", "technologyInterestId") WHERE "contentStreamId" IS NULL`,
    );

    for (const table of [
      'content_streams',
      'user_content_streams',
      'article_streams',
      'digest_stream_pages',
    ]) {
      await queryRunner.query(
        `INSERT INTO "${table}" SELECT * FROM jsonb_populate_recordset(NULL::"${table}", (SELECT "rows" FROM "legacy_stream_schema_archive" WHERE "tableName" = $1))`,
        [table],
      );
    }
    for (const [table, column] of [
      ['article_analyses', 'mainStreamId'],
      ['source_candidates', 'contentStreamId'],
      ['source_coverages', 'contentStreamId'],
      ['source_ingestion_attempts', 'streamIds'],
    ]) {
      const valueExpression =
        column === 'streamIds' ? 'archive."value"' : '(archive."value" #>> \'{}\')::uuid';
      await queryRunner.query(
        `UPDATE "${table}" target SET "${column}" = ${valueExpression} FROM jsonb_to_recordset((SELECT "rows" FROM "legacy_stream_schema_archive" WHERE "tableName" = $1)) AS archive("id" uuid, "value" jsonb) WHERE target."id" = archive."id"`,
        [`${table}.${column}`],
      );
    }
    await queryRunner.query(`DROP TABLE "legacy_stream_schema_archive"`);
  }
}
