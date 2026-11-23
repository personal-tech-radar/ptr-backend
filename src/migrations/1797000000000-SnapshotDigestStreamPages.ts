import { MigrationInterface, QueryRunner } from 'typeorm';

export class SnapshotDigestStreamPages1797000000000 implements MigrationInterface {
  name = 'SnapshotDigestStreamPages1797000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD "streamKey" character varying(120) NOT NULL DEFAULT ''`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD "streamName" character varying(255) NOT NULL DEFAULT ''`,
    );
    await queryRunner.query(
      `UPDATE "digest_stream_pages" page SET "streamKey" = stream."key", "streamName" = stream."name" FROM "content_streams" stream WHERE stream."id" = page."streamId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ALTER COLUMN "streamId" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" DROP CONSTRAINT IF EXISTS "FK_90a835c0bc9925f21a17781287a"`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD CONSTRAINT "FK_digest_stream_page_stream" FOREIGN KEY ("streamId") REFERENCES "content_streams"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" DROP CONSTRAINT IF EXISTS "FK_digest_stream_page_stream"`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ADD CONSTRAINT "FK_90a835c0bc9925f21a17781287a" FOREIGN KEY ("streamId") REFERENCES "content_streams"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_stream_pages" ALTER COLUMN "streamId" SET NOT NULL`,
    );
    await queryRunner.query(`ALTER TABLE "digest_stream_pages" DROP COLUMN "streamName"`);
    await queryRunner.query(`ALTER TABLE "digest_stream_pages" DROP COLUMN "streamKey"`);
  }
}
