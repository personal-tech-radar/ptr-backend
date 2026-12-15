import { MigrationInterface, QueryRunner } from 'typeorm';

export class DropUserArticleDirections1798000500000 implements MigrationInterface {
  name = 'DropUserArticleDirections1798000500000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_article_directions"`);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."user_article_directions_direction_enum"`,
    );
  }
  async down(): Promise<void> {
    // Historical per-user classifications are intentionally not recreated. DigestItem.direction is the immutable historical snapshot.
  }
}
