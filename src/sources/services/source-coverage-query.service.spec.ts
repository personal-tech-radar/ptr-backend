import { SourceCoverageQueryService } from './source-coverage-query.service';

describe('SourceCoverageQueryService', () => {
  it('returns one flat row per taxonomy entry', async () => {
    const qb: any = {};
    for (const method of ['leftJoin', 'where', 'andWhere', 'select', 'addSelect', 'groupBy', 'having', 'andHaving', 'orderBy']) qb[method] = jest.fn().mockReturnValue(qb);
    qb.getRawMany = jest.fn().mockResolvedValue([{
      technologyInterestId: 'technology-1', name: 'TypeScript', kind: 'technology',
      activeSources: '1', degradedSources: '0', disabledSources: '0', observationCount: '2',
    }]);
    const result = await new SourceCoverageQueryService({ createQueryBuilder: jest.fn().mockReturnValue(qb) } as never).findAll({ page: 1, limit: 20 });
    expect(result.data).toEqual([expect.objectContaining({ technologyInterestId: 'technology-1', activeSources: 1, observationCount: 2 })]);
    expect(result.meta.total).toBe(1);
  });
});
