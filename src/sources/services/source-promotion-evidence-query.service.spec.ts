import { SourcePromotionEvidenceQueryService } from './source-promotion-evidence-query.service';

describe('SourcePromotionEvidenceQueryService', () => {
  it('returns source/article/digest evidence with capped promotion progress', async () => {
    const rows = [
      {
        id: 'evidence-1',
        sourceId: 'source-1',
        sourceName: 'Example Source',
        articleId: 'article-1',
        articleTitle: 'An article',
        digestId: 'digest-1',
        digestPeriodKey: '2026-11-23',
        provenance: 'scheduled_daily',
        firstSuccessAt: '2026-11-23T08:00:00.000Z',
        evidenceCount: '4',
      },
    ];
    const qb: Record<string, jest.Mock> = {};
    for (const method of [
      'innerJoin',
      'select',
      'addSelect',
      'where',
      'andWhere',
      'orderBy',
      'skip',
      'take',
    ]) {
      qb[method] = jest.fn(() => qb);
    }
    qb.getRawMany = jest.fn().mockResolvedValue(rows);
    qb.clone = jest.fn(() => ({ getCount: jest.fn().mockResolvedValue(1) }));

    const repo = { createQueryBuilder: jest.fn(() => qb) };
    const result = await new SourcePromotionEvidenceQueryService(repo as never).findAll({
      page: 1,
      limit: 20,
    });

    expect(result.data[0]).toMatchObject({
      id: 'evidence-1',
      sourceName: 'Example Source',
      evidenceCount: 4,
      promotionProgress: 3,
      firstSuccessAt: new Date('2026-11-23T08:00:00.000Z'),
    });
    expect(result.meta).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 });
  });
});
