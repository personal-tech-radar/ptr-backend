import { MigrationInterface, QueryRunner } from 'typeorm';

/** Historical reset slot intentionally remains a no-op; destructive resets belong to an explicit local command. */
export class ResetLocalBusinessData1797000300000 implements MigrationInterface {
  name = 'ResetLocalBusinessData1797000300000';

  async up(_queryRunner: QueryRunner): Promise<void> {
    // Never delete business data from the standard migration chain.
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // The historical migration never changed schema or data in this chain.
  }
}
