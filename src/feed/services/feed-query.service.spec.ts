import { FeedQueryService } from './feed-query.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { DigestDirection } from '../../digest/entities/digest-item.entity';

describe('FeedQueryService', () => {
  it('builds a taxonomy-scored flat feed without legacy stream repositories', async () => {
    const analysisQb: any = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          articleId: 'article-1',
          shortSummary: 'summary',
          article: {
            id: 'article-1', sourceId: 'source-1', title: 'Title',
            url: 'https://example.com/article-1', publishedAt: new Date('2026-11-23T10:00:00Z'),
            status: ArticleStatus.ANALYZED, source: { id: 'source-1', name: 'Source' },
          },
        },
      ]),
    };
    const analysisRepo = { createQueryBuilder: jest.fn().mockReturnValue(analysisQb) };
    const taxonomyRepo = { find: jest.fn().mockResolvedValue([]) };
    const sourceRepo = { find: jest.fn().mockResolvedValue([]) };
    const savedRepo = { createQueryBuilder: jest.fn() };
    const service = new FeedQueryService(
      analysisRepo as any, taxonomyRepo as any, sourceRepo as any, savedRepo as any,
      { findByIds: jest.fn().mockResolvedValue([]) } as any,
      { findById: jest.fn().mockResolvedValue({ id: 'user-1', timezone: 'UTC' }) } as any,
      { buildProfile: jest.fn().mockResolvedValue({ technologyInterestIds: [] }) } as any,
      { computeScore: jest.fn().mockReturnValue({ eligible: true, score: 50, breakdown: {} }) } as any,
      { findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map([['article-1', 'link-1']])) } as any,
    );
    const result = await service.getFeed('user-1', { days: 1, beforeDate: '2026-11-23' });
    expect(result.days[0].articles[0].articleId).toBe('article-1');
    expect(result.days[0].articles[0].direction).toBe(DigestDirection.DISCOVER);
    expect(analysisQb.andWhere).toHaveBeenCalledWith('a.status = :status', { status: ArticleStatus.ANALYZED });
    expect(
      analysisQb.andWhere.mock.calls.some(([sql]: [string]) =>
        sql.includes(
          `NOT ((COALESCE(a."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(a."rawContent"), 0) < 240)`,
        ),
      ),
    ).toBe(true);
  });
});
