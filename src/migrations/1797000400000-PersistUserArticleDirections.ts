import { MigrationInterface, QueryRunner } from 'typeorm';

export class PersistUserArticleDirections1797000400000 implements MigrationInterface {
  name = 'PersistUserArticleDirections1797000400000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "public"."user_article_directions_direction_enum" AS ENUM('discover', 'protect')`);
    await queryRunner.query(`CREATE TABLE "user_article_directions" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "articleId" uuid NOT NULL, "direction" "public"."user_article_directions_direction_enum" NOT NULL, "classifiedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_user_article_directions" PRIMARY KEY ("id"), CONSTRAINT "UQ_user_article_directions_user_article" UNIQUE ("userId", "articleId"), CONSTRAINT "FK_user_article_directions_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE, CONSTRAINT "FK_user_article_directions_article" FOREIGN KEY ("articleId") REFERENCES "articles"("id") ON DELETE CASCADE)`);
    await queryRunner.query(`INSERT INTO "user_article_directions" ("userId", "articleId", "direction") SELECT DISTINCT d."userId", di."articleId", di."direction"::text::"public"."user_article_directions_direction_enum" FROM "digest_items" di INNER JOIN "digests" d ON d."id" = di."digestId" INNER JOIN "articles" a ON a."id" = di."articleId" WHERE d."userId" IS NOT NULL AND di."direction" IS NOT NULL AND a."status" = 'analyzed' AND a."publishedAt" IS NOT NULL AND a."publishedAt" >= now() - interval '30 days' ON CONFLICT ("userId", "articleId") DO NOTHING`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "user_article_directions"`);
    await queryRunner.query(`DROP TYPE "public"."user_article_directions_direction_enum"`);
  }
}
