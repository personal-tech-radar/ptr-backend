import { MigrationInterface, QueryRunner } from 'typeorm';

// Copy sent digest history before later migrations retire live digest and legacy membership rows.
export class ArchiveSentDigests1797000100000 implements MigrationInterface {
  name = 'ArchiveSentDigests1797000100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "digest_archives" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "digestId" uuid NOT NULL,
        "archiveVersion" integer NOT NULL DEFAULT 1,
        "userId" uuid,
        "userEmail" character varying,
        "userDisplayName" character varying,
        "type" character varying NOT NULL,
        "periodKey" character varying NOT NULL,
        "periodStart" TIMESTAMP NOT NULL,
        "periodEnd" TIMESTAMP NOT NULL,
        "subject" text NOT NULL,
        "intro" text NOT NULL,
        "htmlBody" text NOT NULL,
        "textBody" text NOT NULL,
        "status" character varying NOT NULL,
        "deliveryMode" character varying NOT NULL,
        "triggeringAdministratorId" uuid,
        "actualRecipientEmail" character varying,
        "sentAt" TIMESTAMP,
        "buildDebug" jsonb,
        "statisticsSnapshot" jsonb,
        "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "streamPages" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "archivedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_digest_archives" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_digest_archives_digest" UNIQUE ("digestId")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_digest_archives_user_sent" ON "digest_archives" ("userId", "sentAt")`,
    );
    await queryRunner.query(`
      INSERT INTO "digest_archives" (
        "digestId", "userId", "userEmail", "userDisplayName", "type", "periodKey", "periodStart", "periodEnd",
        "subject", "intro", "htmlBody", "textBody", "status", "deliveryMode", "triggeringAdministratorId",
        "actualRecipientEmail", "sentAt", "buildDebug", "statisticsSnapshot", "items", "streamPages"
      )
      SELECT d."id", d."userId", u."email", u."displayName", d."type"::text, d."periodKey", d."periodStart", d."periodEnd",
        d."subject", d."intro", d."htmlBody", d."textBody", d."status"::text, d."deliveryMode"::text,
        d."triggeringAdministratorId", d."actualRecipientEmail", d."sentAt", d."buildDebug", d."statisticsSnapshot",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', di."id", 'articleId', di."articleId", 'position', di."position", 'direction', di."direction"::text,
          'isCandidate', di."isCandidate", 'matchedTechnologyInterestIds', di."matchedTechnologyInterestIds",
          'matchedInterestIds', di."matchedInterestIds", 'scoreBreakdown', di."scoreBreakdown",
          'article', jsonb_build_object('id', a."id", 'sourceId', a."sourceId", 'title', a."title", 'url', a."url",
            'urlHash', a."urlHash", 'titleHash', a."titleHash", 'author', a."author", 'publishedAt', a."publishedAt",
            'summaryFromFeed', a."summaryFromFeed", 'rawContent', a."rawContent", 'status', a."status"::text,
            'contentExtractionMethod', a."contentExtractionMethod"::text, 'contentExtractionConfig', a."contentExtractionConfig",
            'contentFetchedAt', a."contentFetchedAt", 'createdAt', a."createdAt", 'updatedAt', a."updatedAt"),
          'source', CASE WHEN s."id" IS NULL THEN NULL ELSE jsonb_build_object('id', s."id", 'name', s."name", 'url', s."url",
            'type', s."type"::text, 'category', s."category"::text, 'status', s."status"::text, 'maturity', s."maturity"::text,
            'canonicalUrl', s."canonicalUrl", 'feedUrl', s."feedUrl") END,
          'analysis', CASE WHEN aa."id" IS NULL THEN NULL ELSE jsonb_build_object('id', aa."id", 'articleId', aa."articleId",
            'preScreenIsRelevant', aa."preScreenIsRelevant", 'preScreenReason', aa."preScreenReason", 'preScreenAt', aa."preScreenAt",
            'fullAnalysisAt', aa."fullAnalysisAt", 'shortSummary', aa."shortSummary", 'longSummary', aa."longSummary",
            'whyItMatters', aa."whyItMatters", 'practicalValue', aa."practicalValue", 'tags', aa."tags",
            'relevanceScore', aa."relevanceScore", 'qualityScore', aa."qualityScore", 'finalScore', aa."finalScore",
            'complexityLevel', aa."complexityLevel"::text, 'materialType', aa."materialType"::text, 'urgencyScore', aa."urgencyScore",
            'evergreen', aa."evergreen", 'breakingChanges', aa."breakingChanges", 'releaseData', aa."releaseData", 'securityData', aa."securityData",
            'mainStreamId', aa."mainStreamId") END,
          'legacyStreamMembership', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', ast."id", 'streamId', ast."streamId",
            'streamKey', cs."key", 'streamName', cs."name", 'isPrimary', ast."isPrimary", 'createdAt', ast."createdAt") ORDER BY ast."createdAt", ast."id")
            FROM "article_streams" ast JOIN "content_streams" cs ON cs."id" = ast."streamId" WHERE ast."articleId" = a."id"), '[]'::jsonb),
          'legacyTechnologyMembership', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', ati."id", 'technologyInterestId', ati."technologyInterestId",
            'kind', ti."kind"::text, 'name', ti."name", 'normalizedName', ti."normalizedName", 'aliases', ti."aliases", 'createdAt', ati."createdAt") ORDER BY ati."createdAt", ati."id")
            FROM "article_technology_interests" ati JOIN "technology_interests" ti ON ti."id" = ati."technologyInterestId" WHERE ati."articleId" = a."id"), '[]'::jsonb)
        ) ORDER BY di."position", di."id") FROM "digest_items" di JOIN "articles" a ON a."id" = di."articleId"
          LEFT JOIN "sources" s ON s."id" = a."sourceId" LEFT JOIN "article_analyses" aa ON aa."articleId" = a."id" WHERE di."digestId" = d."id"), '[]'::jsonb),
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id', sp."id", 'streamId', sp."streamId", 'streamKey', sp."streamKey", 'streamName', sp."streamName", 'createdAt', sp."createdAt") ORDER BY sp."createdAt", sp."id") FROM "digest_stream_pages" sp WHERE sp."digestId" = d."id"), '[]'::jsonb)
      FROM "digests" d LEFT JOIN "users" u ON u."id" = d."userId" WHERE d."status" = 'sent'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_digest_archives_user_sent"`);
    await queryRunner.query(`DROP TABLE "digest_archives"`);
  }
}
