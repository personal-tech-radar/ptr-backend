import { QueryRunner } from 'typeorm';
import { RemoveLegacyUserPreferences1796000400000 } from './1796000400000-RemoveLegacyUserPreferences';

describe('RemoveLegacyUserPreferences migration', () => {
  it('archives values before dropping retired columns and restores them on rollback', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const runner = { query } as unknown as QueryRunner;
    const migration = new RemoveLegacyUserPreferences1796000400000();

    await migration.up(runner);
    await migration.down(runner);

    const calls = query.mock.calls.map(([sql]) => String(sql));
    const archive = calls.findIndex((sql) =>
      sql.includes('INSERT INTO "legacy_user_preferences_archive"'),
    );
    const drop = calls.findIndex((sql) => sql.includes('DROP COLUMN IF EXISTS "level"'));
    const restore = calls.findIndex((sql) => sql.includes('UPDATE "users" user_row'));
    expect(archive).toBeGreaterThanOrEqual(0);
    expect(drop).toBeGreaterThan(archive);
    expect(restore).toBeGreaterThan(drop);
    expect(calls.some((sql) => sql.includes('DROP TABLE "legacy_user_preferences_archive"'))).toBe(
      true,
    );
  });
});
