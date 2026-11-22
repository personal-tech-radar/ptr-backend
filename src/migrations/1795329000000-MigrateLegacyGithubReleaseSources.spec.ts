import { QueryRunner } from 'typeorm';
import { MigrateLegacyGithubReleaseSources1795329000000 } from './1795329000000-MigrateLegacyGithubReleaseSources';

describe('MigrateLegacyGithubReleaseSources migration', () => {
  it('uses non-destructive updates and leaves article/source rows intact', async () => {
    const query = jest.fn().mockResolvedValue([]);

    await new MigrateLegacyGithubReleaseSources1795329000000().up({
      query,
    } as unknown as QueryRunner);

    expect(query).toHaveBeenCalledTimes(4);
    const calls = query.mock.calls as unknown as [string][];
    expect(calls.every(([sql]) => !/\bDELETE\b/i.test(sql))).toBe(true);
    expect(calls[0][0]).toContain(`"type" = 'web'`);
    expect(calls[1][0]).toContain(`"status" = 'rejected'`);
  });
});
