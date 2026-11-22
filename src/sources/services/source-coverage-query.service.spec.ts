import { SourceCoverageQueryService } from './source-coverage-query.service';

describe('SourceCoverageQueryService', () => {
  it('includes taxonomy-only coverage rows with a null stream', async () => {
    const makeQueryBuilder = (rows: unknown[]) => {
      const qb: Record<string, jest.Mock> = {};
      for (const method of [
        'innerJoin',
        'leftJoin',
        'where',
        'andWhere',
        'select',
        'addSelect',
        'groupBy',
        'addGroupBy',
        'having',
        'andHaving',
        'orderBy',
        'addOrderBy',
      ]) {
        qb[method] = jest.fn(() => qb);
      }
      qb.getRawMany = jest.fn().mockResolvedValue(rows);
      return qb;
    };
    const streamQuery = makeQueryBuilder([
      {
        technologyInterestId: 'technology-1',
        name: 'TypeScript',
        kind: 'technology',
        streamId: 'stream-1',
        streamKey: 'discover',
        activeSources: '1',
        degradedSources: '0',
        disabledSources: '0',
      },
    ]);
    const taxonomyOnlyQuery = makeQueryBuilder([
      {
        technologyInterestId: 'technology-1',
        name: 'TypeScript',
        kind: 'technology',
        streamId: null,
        streamKey: null,
        activeSources: '0',
        degradedSources: '1',
        disabledSources: '0',
      },
    ]);
    const taxonomyRepo = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(streamQuery)
        .mockReturnValueOnce(taxonomyOnlyQuery),
    };

    const result = await new SourceCoverageQueryService(taxonomyRepo as never).findAll({
      page: 1,
      limit: 20,
    });

    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ streamId: null, streamKey: null, degradedSources: 1 }),
      ]),
    );
    expect(result.meta.total).toBe(2);
    expect(taxonomyOnlyQuery.innerJoin).toHaveBeenCalledWith(
      'source_coverages',
      'coverage',
      expect.stringContaining('contentStreamId" IS NULL'),
    );
  });
});
