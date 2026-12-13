/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveGithubReleaseSourceFlow1795329000001 implements MigrationInterface {
  name = 'RemoveGithubReleaseSourceFlow1795329000001';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const rows = await queryRunner.query(
      `SELECT
         (SELECT COUNT(*) FROM "sources" WHERE "type"::text = 'github_release') +
         (SELECT COUNT(*) FROM "source_candidates" WHERE "expectedSourceType"::text = 'github_release') +
         (SELECT COUNT(*) FROM "source_candidates" WHERE "detectedType"::text = 'github_release') AS "count"`,
    );
    if (Number(rows[0]?.count ?? 0) > 0) {
      throw new Error(
        'Cannot remove GitHub Releases while source or candidate rows still use github_release; disable or migrate those rows first',
      );
    }

    await this.removeEnumValue(queryRunner, 'sources_type_enum', 'sources', 'type', [
      'rss',
      'atom',
      'web',
    ]);
    await this.removeEnumValue(
      queryRunner,
      'source_candidates_expectedsourcetype_enum',
      'source_candidates',
      'expectedSourceType',
      ['rss', 'atom', 'web'],
    );
    await this.removeEnumValue(
      queryRunner,
      'source_candidates_detectedtype_enum',
      'source_candidates',
      'detectedType',
      ['rss', 'atom', 'web'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const typeName of [
      'sources_type_enum',
      'source_candidates_expectedsourcetype_enum',
      'source_candidates_detectedtype_enum',
    ]) {
      const exists = await queryRunner.query(
        `SELECT EXISTS (
           SELECT 1 FROM pg_type t
           JOIN pg_enum e ON e.enumtypid = t.oid
           WHERE t.typname = '${typeName}' AND e.enumlabel = 'github_release'
         ) AS "exists"`,
      );
      if (!exists[0]?.exists) {
        await queryRunner.query(`ALTER TYPE "public"."${typeName}" ADD VALUE 'github_release'`);
      }
    }
  }

  private async removeEnumValue(
    queryRunner: QueryRunner,
    typeName: string,
    tableName: string,
    columnName: string,
    labels: string[],
  ): Promise<void> {
    const exists = await queryRunner.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_type t
         JOIN pg_enum e ON e.enumtypid = t.oid
         WHERE t.typname = '${typeName}' AND e.enumlabel = 'github_release'
       ) AS "exists"`,
    );
    if (!exists[0]?.exists) return;

    const oldType = `${typeName}_old`;
    await queryRunner.query(
      `CREATE TYPE "public"."${oldType}" AS ENUM(${labels.map((label) => `'${label}'`).join(', ')})`,
    );
    await queryRunner.query(
      `ALTER TABLE "${tableName}" ALTER COLUMN "${columnName}" TYPE "public"."${oldType}" USING "${columnName}"::text::"public"."${oldType}"`,
    );
    await queryRunner.query(`DROP TYPE "public"."${typeName}"`);
    await queryRunner.query(`ALTER TYPE "public"."${oldType}" RENAME TO "${typeName}"`);
  }
}
