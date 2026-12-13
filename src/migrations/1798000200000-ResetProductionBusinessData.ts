import { MigrationInterface, QueryRunner } from 'typeorm';

/** Remove all user/content data while retaining administrator accounts and migration metadata. */
export class ResetProductionBusinessData1798000200000 implements MigrationInterface {
  name = 'ResetProductionBusinessData1798000200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // This migration is transactional, but it cannot fence BullMQ workers. Quiesce the API,
    // schedulers, and workers before applying it; otherwise concurrent inserts may race the reset.
    for (const table of [
      'email_verification_tokens',
      'password_reset_tokens',
      'refresh_tokens',
      'user_article_directions',
      'user_article_openings',
      'saved_articles',
      'personal_article_links',
      'permanent_article_actions',
      'article_feedbacks',
      'article_technology_interests',
      'article_analyses',
      'source_promotion_evidence',
      'source_taxonomy_observations',
      'digest_delivery_facts',
      'digest_items',
      'digest_archives',
      'digests',
      'discovery_quota_records',
      'source_candidates',
      'source_coverages',
      'source_ingestion_attempts',
      'user_source_preferences',
      'web_source_configs',
      'taxonomy_source_discovery_requests',
      'user_technology_interests',
      'articles',
      'sources',
      'users',
      'technology_interests',
      'info_pages',
      'legacy_stream_schema_archive',
    ]) {
      await queryRunner.query(`DELETE FROM "${table}"`);
    }
  }

  down(queryRunner: QueryRunner): Promise<void> {
    // Business data deleted by this migration cannot be reconstructed safely.
    void queryRunner;
    return Promise.resolve();
  }
}
