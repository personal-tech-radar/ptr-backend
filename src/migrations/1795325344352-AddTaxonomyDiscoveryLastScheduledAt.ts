import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTaxonomyDiscoveryLastScheduledAt1795325344352 implements MigrationInterface {
  name = 'AddTaxonomyDiscoveryLastScheduledAt1795325344352';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "taxonomy_source_discovery_requests" ADD "lastScheduledAt" TIMESTAMP`,
    );
    await queryRunner.query(
      `UPDATE "taxonomy_source_discovery_requests" SET "lastScheduledAt" = COALESCE("lastAttemptAt", "requestedAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "taxonomy_source_discovery_requests" DROP COLUMN "lastScheduledAt"`,
    );
  }
}
