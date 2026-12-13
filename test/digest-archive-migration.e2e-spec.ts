import { DataSource, QueryRunner } from 'typeorm';
import { ArchiveSentDigests1797000100000 } from '../src/migrations/1797000100000-ArchiveSentDigests';

const queryRows = async <T>(runner: QueryRunner, query: string, parameters?: unknown[]) => {
  const result: unknown = await runner.query(query, parameters);
  if (!Array.isArray(result)) throw new Error('Expected a row set from database');
  return result as T[];
};

describe('sent digest archive migration (e2e)', () => {
  let dataSource: DataSource;
  let runner: QueryRunner;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST || 'localhost',
      port: Number(process.env.DB_PORT) || 5432,
      username: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      database: process.env.DB_NAME || 'ptr',
    });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
  });

  afterAll(async () => {
    if (runner?.isReleased === false) await runner.release();
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  it('copies sent payloads, item order, and legacy memberships without touching live rows', async () => {
    await runner.startTransaction();
    try {
      await runner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
      await runner.query(`CREATE SCHEMA "archive_migration_fixture"`);
      await runner.query(`SET search_path TO "archive_migration_fixture", public`);
      await runner.query(`
        CREATE TABLE "users" ("id" uuid PRIMARY KEY, "email" varchar, "displayName" varchar);
        CREATE TABLE "digests" (
          "id" uuid PRIMARY KEY, "userId" uuid, "type" varchar, "periodKey" varchar,
          "periodStart" timestamp, "periodEnd" timestamp, "subject" text, "intro" text,
          "htmlBody" text, "textBody" text, "status" varchar, "deliveryMode" varchar,
          "triggeringAdministratorId" uuid, "actualRecipientEmail" varchar, "sentAt" timestamp,
          "buildDebug" jsonb, "statisticsSnapshot" jsonb
        );
        CREATE TABLE "articles" (
          "id" uuid PRIMARY KEY, "sourceId" uuid, "title" text, "url" text, "urlHash" text,
          "titleHash" text, "author" text, "publishedAt" timestamp, "summaryFromFeed" text,
          "rawContent" text, "status" varchar, "contentExtractionMethod" varchar,
          "contentExtractionConfig" jsonb, "contentFetchedAt" timestamp, "createdAt" timestamp,
          "updatedAt" timestamp
        );
        CREATE TABLE "sources" (
          "id" uuid PRIMARY KEY, "name" text, "url" text, "type" varchar, "category" varchar,
          "status" varchar, "maturity" varchar, "canonicalUrl" text, "feedUrl" text
        );
        CREATE TABLE "article_analyses" (
          "id" uuid PRIMARY KEY, "articleId" uuid, "preScreenIsRelevant" boolean,
          "preScreenReason" text, "preScreenAt" timestamp, "fullAnalysisAt" timestamp,
          "shortSummary" text, "longSummary" text, "whyItMatters" text, "practicalValue" text,
          "tags" jsonb, "relevanceScore" numeric, "qualityScore" numeric, "finalScore" numeric,
          "complexityLevel" varchar, "materialType" varchar, "urgencyScore" numeric,
          "evergreen" boolean, "breakingChanges" jsonb, "releaseData" jsonb, "securityData" jsonb,
          "mainStreamId" uuid
        );
        CREATE TABLE "digest_items" (
          "id" uuid PRIMARY KEY, "digestId" uuid, "articleId" uuid, "position" integer,
          "direction" varchar, "isCandidate" boolean, "matchedTechnologyInterestIds" jsonb,
          "matchedInterestIds" jsonb, "scoreBreakdown" jsonb
        );
        CREATE TABLE "content_streams" ("id" uuid PRIMARY KEY, "key" varchar, "name" varchar);
        CREATE TABLE "article_streams" (
          "id" uuid PRIMARY KEY, "articleId" uuid, "streamId" uuid, "isPrimary" boolean, "createdAt" timestamp
        );
        CREATE TABLE "technology_interests" (
          "id" uuid PRIMARY KEY, "kind" varchar, "name" varchar, "normalizedName" varchar,
          "aliases" jsonb, "createdAt" timestamp
        );
        CREATE TABLE "article_technology_interests" (
          "id" uuid PRIMARY KEY, "articleId" uuid, "technologyInterestId" uuid, "createdAt" timestamp
        );
        CREATE TABLE "digest_stream_pages" (
          "id" uuid PRIMARY KEY, "digestId" uuid, "streamId" uuid, "streamKey" varchar, "streamName" varchar, "createdAt" timestamp
        );
      `);

      const userId = '00000000-0000-4000-8000-000000000001';
      const digestId = '00000000-0000-4000-8000-000000000002';
      const articleOne = '00000000-0000-4000-8000-000000000003';
      const articleTwo = '00000000-0000-4000-8000-000000000004';
      const sourceId = '00000000-0000-4000-8000-000000000005';
      const streamId = '00000000-0000-4000-8000-000000000006';
      const technologyId = '00000000-0000-4000-8000-000000000007';

      await runner.query(`INSERT INTO "users" VALUES ($1, $2, $3)`, [
        userId,
        'archive@example.com',
        'Archive User',
      ]);
      await runner.query(
        `INSERT INTO "digests" VALUES ($1, $2, 'daily', '2026-11-22', '2026-11-22T09:00:00Z', '2026-11-23T09:00:00Z', 'Subject', 'Intro', '<html>body</html>', 'body', 'sent', 'scheduled', NULL, 'archive@example.com', '2026-11-22T09:01:00Z', $3, $4),
          ($5, $2, 'daily', 'not-sent', '2026-11-23T09:00:00Z', '2026-11-24T09:00:00Z', 'Draft', 'Draft', '<html>draft</html>', 'draft', 'draft', 'scheduled', NULL, NULL, NULL, NULL, NULL)`,
        [
          digestId,
          userId,
          JSON.stringify({ marker: 'debug' }),
          JSON.stringify({ count: 2 }),
          '00000000-0000-4000-8000-000000000008',
        ],
      );
      await runner.query(
        `INSERT INTO "sources" VALUES ($1, 'Source', 'https://source.example', 'web', 'other', 'active', 'mature', 'https://source.example', 'https://source.example/feed')`,
        [sourceId],
      );
      await runner.query(
        `INSERT INTO "articles" VALUES
          ($1, $3, 'First', 'https://source.example/1', 'u1', 't1', 'Author', '2026-11-21T00:00:00Z', 'Summary 1', 'RAW-1', 'published', 'readability', $4, '2026-11-21T01:00:00Z', '2026-11-21T00:00:00Z', '2026-11-21T01:00:00Z'),
          ($2, $3, 'Second', 'https://source.example/2', 'u2', 't2', 'Author', '2026-11-21T00:00:00Z', 'Summary 2', 'RAW-2', 'published', 'readability', NULL, NULL, '2026-11-21T00:00:00Z', '2026-11-21T00:00:00Z')`,
        [articleOne, articleTwo, sourceId, JSON.stringify({ mode: 'reader' })],
      );
      await runner.query(
        `INSERT INTO "digest_items" VALUES ($1, $3, $4, 2, 'protect', false, '["tech-2"]', '["interest-2"]', '{"score":2}'), ($2, $3, $5, 1, 'discover', true, '[]', '[]', '{"score":1}')`,
        [
          '00000000-0000-4000-8000-000000000009',
          '00000000-0000-4000-8000-00000000000a',
          digestId,
          articleOne,
          articleTwo,
        ],
      );
      await runner.query(`INSERT INTO "content_streams" VALUES ($1, 'legacy', 'Legacy stream')`, [
        streamId,
      ]);
      await runner.query(
        `INSERT INTO "article_streams" VALUES ('00000000-0000-4000-8000-00000000000b', $1, $2, true, '2026-11-21T00:00:00Z')`,
        [articleOne, streamId],
      );
      await runner.query(
        `INSERT INTO "technology_interests" VALUES ($1, 'technology', 'TypeScript', 'typescript', '["ts"]', '2026-11-21T00:00:00Z')`,
        [technologyId],
      );
      await runner.query(
        `INSERT INTO "article_technology_interests" VALUES ('00000000-0000-4000-8000-00000000000c', $1, $2, '2026-11-21T00:00:00Z')`,
        [articleOne, technologyId],
      );
      await runner.query(
        `INSERT INTO "digest_stream_pages" VALUES ('00000000-0000-4000-8000-00000000000d', $1, $2, 'legacy', 'Legacy stream', '2026-11-22T00:00:00Z')`,
        [digestId, streamId],
      );

      await new ArchiveSentDigests1797000100000().up(runner);
      const archives = await queryRows<{
        payload: Record<string, unknown>;
        items: Record<string, unknown>[];
        streamPages: Record<string, unknown>[];
      }>(
        runner,
        `SELECT jsonb_build_object('digestId', "digestId", 'userEmail', "userEmail", 'subject', "subject", 'htmlBody', "htmlBody", 'textBody', "textBody", 'buildDebug', "buildDebug", 'statisticsSnapshot', "statisticsSnapshot") AS payload, "items", "streamPages" FROM "digest_archives"`,
      );
      expect(archives).toHaveLength(1);
      expect(archives[0].payload).toEqual(
        expect.objectContaining({
          digestId,
          userEmail: 'archive@example.com',
          subject: 'Subject',
          htmlBody: '<html>body</html>',
          textBody: 'body',
          buildDebug: { marker: 'debug' },
          statisticsSnapshot: { count: 2 },
        }),
      );
      expect(archives[0].items.map((item) => item.position)).toEqual([1, 2]);
      expect(archives[0].items[0]).toEqual(
        expect.objectContaining({ articleId: articleTwo, direction: 'discover' }),
      );
      const secondItem = archives[0].items[1] as {
        legacyStreamMembership: Record<string, unknown>[];
      };
      const firstItem = archives[0].items[0] as {
        legacyTechnologyMembership: Record<string, unknown>[];
      };
      expect(secondItem.legacyStreamMembership).toEqual([
        expect.objectContaining({ streamId, streamKey: 'legacy', streamName: 'Legacy stream' }),
      ]);
      expect(firstItem.legacyTechnologyMembership).toEqual([]);
      expect(archives[0].streamPages).toEqual([
        expect.objectContaining({ streamId, streamKey: 'legacy', streamName: 'Legacy stream' }),
      ]);
      await expect(runner.query(`SELECT count(*)::int AS count FROM "digests"`)).resolves.toEqual([
        { count: 2 },
      ]);
      await runner.rollbackTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    }
  });
});
