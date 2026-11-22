import { QueryRunner } from 'typeorm';
import { RemoveGithubReleaseSourceFlow1795329000001 } from './1795329000001-RemoveGithubReleaseSourceFlow';

describe('RemoveGithubReleaseSourceFlow migration', () => {
  it('refuses to remove enum values while legacy rows exist', async () => {
    const query = jest.fn().mockResolvedValue([{ count: '1' }]);

    await expect(
      new RemoveGithubReleaseSourceFlow1795329000001().up({ query } as unknown as QueryRunner),
    ).rejects.toThrow('source or candidate rows still use github_release');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('does not delete legacy rows as part of rollback protection', async () => {
    const query = jest.fn().mockResolvedValue([{ count: '0' }, [{ exists: false }]]);

    await new RemoveGithubReleaseSourceFlow1795329000001().up({
      query,
    } as unknown as QueryRunner);

    expect(query.mock.calls.some(([sql]) => String(sql).includes('DELETE'))).toBe(false);
  });
});
