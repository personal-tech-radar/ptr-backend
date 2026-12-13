import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDigestDeliveryFacts1796000200000 implements MigrationInterface {
  name = 'CreateDigestDeliveryFacts1796000200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "digest_delivery_facts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "digestId" uuid NOT NULL, "userId" uuid NOT NULL, "type" "public"."digests_type_enum" NOT NULL, "periodKey" character varying NOT NULL, "targetRecipientEmail" character varying NOT NULL, "firstSucceededAt" TIMESTAMP NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_digest_delivery_facts_digest" UNIQUE ("digestId"), CONSTRAINT "PK_digest_delivery_facts" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_digest_delivery_facts_user_type_success" ON "digest_delivery_facts" ("userId", "type", "firstSucceededAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_delivery_facts" ADD CONSTRAINT "FK_digest_delivery_facts_digest" FOREIGN KEY ("digestId") REFERENCES "digests"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "digest_delivery_facts" ADD CONSTRAINT "FK_digest_delivery_facts_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "digest_delivery_facts"`);
  }
}
