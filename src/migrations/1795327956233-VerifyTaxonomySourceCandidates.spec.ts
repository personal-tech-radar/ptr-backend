import { VerifyTaxonomySourceCandidates1795327956233 } from './1795327956233-VerifyTaxonomySourceCandidates';

describe('VerifyTaxonomySourceCandidates migration', () => {
  it('refuses rollback instead of deleting taxonomy-only coverage', async () => {
    const queryRunner = { query: jest.fn().mockResolvedValue([{ count: 1 }]) };

    await expect(
      new VerifyTaxonomySourceCandidates1795327956233().down(queryRunner as never),
    ).rejects.toThrow('Cannot safely revert');
    expect(queryRunner.query).toHaveBeenCalledTimes(1);
  });
});
