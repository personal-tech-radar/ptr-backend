import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCandidateProvenanceToDigestItems1796000100000 implements MigrationInterface {
  name = 'AddCandidateProvenanceToDigestItems1796000100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "digest_items" ADD "isCandidate" boolean DEFAULT null`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "digest_items" DROP COLUMN "isCandidate"`);
  }
}
