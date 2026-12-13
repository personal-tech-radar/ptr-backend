import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { BootstrapLegacyProductCatalog1785945600000 } from '../src/migrations/1785945600000-BootstrapLegacyProductCatalog';

describe('Legacy product catalog bootstrap migration (e2e)', () => {
  let dataSource: DataSource;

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
  });

  afterAll(async () => dataSource.destroy());

  it('is idempotent and preserves established user-controlled fields', async () => {
    const legacyManifest = JSON.parse(
      readFileSync(join(process.cwd(), 'config', 'legacy-user.manifest.json'), 'utf8'),
    ) as { user: { contentStreamKeys: string[] } };
    const migration = new BootstrapLegacyProductCatalog1785945600000();
    const runner = dataSource.createQueryRunner();
    await runner.connect();

    const [{ count: beforeCandidateCount }] = await runner.query(
      'SELECT count(*)::int count FROM source_candidates',
    );
    const [{ count: beforeQuotaCount }] = await runner.query(
      'SELECT count(*)::int count FROM discovery_quota_records',
    );

    await runner.startTransaction();
    try {
      // This migration predates the Discover/Protect schema. Keep its historical coverage
      // isolated by supplying only the retired columns/tables it legitimately consumes; the
      // transaction rollback removes these compatibility fixtures and all bootstrap writes.
      await runner.query(`
        DO $$ BEGIN
          CREATE TYPE "public"."users_level_enum" AS ENUM ('junior', 'middle', 'senior');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
      `);
      await runner.query(`
        ALTER TABLE "users"
          ADD COLUMN IF NOT EXISTS "level" "public"."users_level_enum",
          ADD COLUMN IF NOT EXISTS "dailyDigestEnabled" boolean NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "weeklyDigestEnabled" boolean NOT NULL DEFAULT false
      `);
      await runner.query(`
        CREATE TEMP TABLE "content_streams" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "key" character varying NOT NULL
        ) ON COMMIT DROP
      `);
      await runner.query(`
        CREATE TEMP TABLE "sources" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "name" character varying NOT NULL,
          "url" character varying NOT NULL UNIQUE,
          "canonicalUrl" character varying NOT NULL,
          "feedUrl" character varying,
          "type" character varying NOT NULL,
          "category" character varying NOT NULL,
          "enabled" boolean NOT NULL,
          "status" character varying NOT NULL,
          "trustScore" numeric(5, 2) NOT NULL
        ) ON COMMIT DROP
      `);
      await runner.query(`
        CREATE TEMP TABLE "web_source_configs" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "sourceId" uuid NOT NULL UNIQUE,
          "entryUrls" jsonb,
          "preferredDiscoveryMethod" character varying,
          "allowedPathPatterns" jsonb
        ) ON COMMIT DROP
      `);
      await runner.query(`
        CREATE TEMP TABLE "user_content_streams" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "userId" uuid NOT NULL,
          "contentStreamId" uuid NOT NULL,
          UNIQUE ("userId", "contentStreamId")
        ) ON COMMIT DROP
      `);
      for (const key of legacyManifest.user.contentStreamKeys) {
        await runner.query('INSERT INTO "content_streams" ("key") VALUES ($1)', [key]);
      }
      await runner.query(`
        INSERT INTO "users" (
          "email", "passwordHash", "displayName", "timezone", "githubUrl", "level",
          "dailyDigestEnabled", "weeklyDigestEnabled"
        ) VALUES ('miter.sidorov@gmail.com', 'existing-password', 'Existing user', 'UTC', NULL,
          'middle', false, false)
        ON CONFLICT ("email") DO UPDATE SET
          "passwordHash" = 'existing-password', "displayName" = 'Existing user',
          "timezone" = 'UTC', "githubUrl" = NULL, "level" = 'middle',
          "dailyDigestEnabled" = false, "weeklyDigestEnabled" = false
      `);
      const [beforeUser] = await runner.query(
        'SELECT timezone, "githubUrl", "passwordHash" FROM users WHERE lower(email)=$1',
        ['miter.sidorov@gmail.com'],
      );
      await migration.up(runner);
      const [{ count: firstSourceCount }] = await runner.query(
        'SELECT count(*)::int count FROM "sources"',
      );
      await migration.up(runner);

      const [{ count: sourceCount, uniqueCount }] = await runner.query(
        'SELECT count(*)::int count, count(DISTINCT url)::int "uniqueCount" FROM "sources"',
      );
      const [afterUser] = await runner.query(
        'SELECT timezone, "githubUrl", "passwordHash" FROM users WHERE lower(email)=$1',
        ['miter.sidorov@gmail.com'],
      );
      const [{ count: afterCandidateCount }] = await runner.query(
        'SELECT count(*)::int count FROM source_candidates',
      );
      const [{ count: afterQuotaCount }] = await runner.query(
        'SELECT count(*)::int count FROM discovery_quota_records',
      );

      expect(firstSourceCount).toBeGreaterThan(0);
      expect(sourceCount).toBe(firstSourceCount);
      expect(uniqueCount).toBe(firstSourceCount);
      expect(afterUser).toEqual(beforeUser);
      expect(afterCandidateCount).toBe(beforeCandidateCount);
      expect(afterQuotaCount).toBe(beforeQuotaCount);
      await runner.rollbackTransaction();
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    }
    await runner.release();
  });
});
