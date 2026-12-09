import { MigrationInterface, QueryRunner } from 'typeorm';

export class BackfillPromotedSourceStatus1797000600000 implements MigrationInterface {
  name = 'BackfillPromotedSourceStatus1797000600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // Maturity is the durable promotion decision; repair only the stale operational status.
    await queryRunner.query(`UPDATE "sources" SET "status" = 'active', "enabled" = true WHERE "maturity" = 'active' AND "status" = 'candidate' AND "deletedAt" IS NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Do not guess which active rows were stale candidates; this data repair is intentionally irreversible.
  }
}
