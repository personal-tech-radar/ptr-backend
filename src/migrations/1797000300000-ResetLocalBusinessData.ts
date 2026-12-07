import { MigrationInterface, QueryRunner } from 'typeorm';

/** Clear local business data only when an operator explicitly enables the reset gate. */
export class ResetLocalBusinessData1797000300000 implements MigrationInterface {
  name = 'ResetLocalBusinessData1797000300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (process.env.PTR_ALLOW_FULL_DATA_RESET !== 'yes') {
      throw new Error(
        'ResetLocalBusinessData1797000300000 requires PTR_ALLOW_FULL_DATA_RESET=yes.',
      );
    }

    await queryRunner.query(`
      TRUNCATE TABLE
        "administrator_revoked_tokens",
        "administrators",
        "article_analyses",
        "article_feedbacks",
        "article_technology_interests",
        "articles",
        "digest_archives",
        "digest_delivery_facts",
        "digest_items",
        "digests",
        "discovery_quota_records",
        "email_verification_tokens",
        "info_pages",
        "legacy_stream_schema_archive",
        "password_reset_tokens",
        "permanent_article_actions",
        "personal_article_links",
        "refresh_tokens",
        "saved_articles",
        "source_candidates",
        "source_coverages",
        "source_ingestion_attempts",
        "source_promotion_evidence",
        "source_taxonomy_observations",
        "sources",
        "taxonomy_source_discovery_requests",
        "technology_interests",
        "user_article_openings",
        "user_source_preferences",
        "user_technology_interests",
        "users",
        "web_source_configs"
      RESTART IDENTITY CASCADE
    `);
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Business data removed by this local-only reset cannot be reconstructed safely.
  }
}
