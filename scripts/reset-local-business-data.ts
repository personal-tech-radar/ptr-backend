import 'dotenv/config';
import { DataSource } from 'typeorm';
import { AppDataSource } from '../src/common/database/data-source';

/** Explicitly destructive local-only reset. Run manually, never from migration or application startup. */
async function main(): Promise<void> {
  if (process.env.PTR_ALLOW_FULL_DATA_RESET !== 'yes') {
    throw new Error('Set PTR_ALLOW_FULL_DATA_RESET=yes to reset the configured local database.');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to reset a production database.');
  }
  const dataSource = new DataSource(AppDataSource);
  await dataSource.initialize();
  try {
    await dataSource.query(`
      TRUNCATE TABLE
        "administrator_revoked_tokens", "administrators", "article_analyses", "article_feedbacks",
        "article_technology_interests", "articles", "digest_archives", "digest_delivery_facts",
        "digest_items", "digests", "discovery_quota_records", "email_verification_tokens", "info_pages",
        "legacy_stream_schema_archive", "password_reset_tokens", "permanent_article_actions",
        "personal_article_links", "refresh_tokens", "saved_articles", "source_candidates", "source_coverages",
        "source_ingestion_attempts", "source_promotion_evidence", "source_taxonomy_observations", "sources",
        "taxonomy_source_discovery_requests", "technology_interests", "user_article_openings",
        "user_source_preferences", "user_technology_interests", "users", "web_source_configs"
      RESTART IDENTITY CASCADE`);
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
