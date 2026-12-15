/* eslint-disable @typescript-eslint/require-await */
import { PublicArticlesService } from './public-articles.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';

describe('PublicArticlesService', () => {
  it('maps renderable public metadata and counters without internal processing fields', async () => {
    const analyses = {};
    const taxonomyLinks = {
      find: jest.fn(async () => [
        {
          articleId: 'article-1',
          technologyInterest: {
            id: 'technology-1',
            name: 'NestJS',
            kind: TechnologyInterestKind.TECHNOLOGY,
          },
        },
      ]),
    };
    const service = new PublicArticlesService(analyses as never, taxonomyLinks as never);
    const article = {
      id: 'article-1',
      title: 'Safe NestJS APIs',
      url: 'https://publisher.example/article',
      source: { id: 'source-1', name: 'Publisher', type: 'rss' },
      author: 'Author',
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      summaryFromFeed: 'Fallback',
      publicClickCount: 4,
      personalTrackedOpenCount: 3,
      createdAt: new Date('2026-08-01T11:00:00Z'),
      updatedAt: new Date('2026-08-01T12:00:00Z'),
      urlHash: 'internal-hash',
      status: 'analyzed',
    };

    const [result] = await service.mapMany([
      {
        articleId: article.id,
        article,
        shortSummary: 'Expanded public summary',
        longSummary: 'Detailed article-page summary',
        whyItMatters: 'It helps teams make safer API choices.',
        qualityScore: 88,
      } as never,
    ]);

    expect(result).toMatchObject({
      id: 'article-1',
      originalUrl: 'https://publisher.example/article',
      publicRedirectUrl: '/go/articles/article-1',
      summary: 'Expanded public summary',
      longSummary: 'Detailed article-page summary',
      whyItMatters: 'It helps teams make safer API choices.',
      technologies: [{ id: 'technology-1', name: 'NestJS' }],
      publicClickCount: 4,
      personalTrackedOpenCount: 3,
      totalClickCount: 7,
    });
    expect(result).not.toHaveProperty('urlHash');
    expect(result).not.toHaveProperty('status');
  });
});

function queryBuilder(result: unknown = null) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'innerJoinAndSelect',
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
  ])
    qb[method] = jest.fn().mockReturnValue(qb);
  qb.getOne = jest.fn().mockResolvedValue(result);
  qb.getManyAndCount = jest.fn().mockResolvedValue([[result].filter(Boolean), result ? 1 : 0]);
  return qb;
}

describe('PublicArticlesService readiness predicates', () => {
  it('serves a globally accepted article below quality 50 when analysis is ready and current', async () => {
    const article = {
      id: 'article-low-quality',
      title: 'Accepted article',
      url: 'https://publisher.example/article',
      source: { id: 'source-1', name: 'Publisher', type: 'rss', deletedAt: null },
      author: null,
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      status: 'analyzed',
      deletedAt: null,
    };
    const analysis = {
      articleId: article.id,
      article,
      fullAnalysisAt: new Date('2026-08-01T11:00:00Z'),
      invalidatedAt: null,
      contentClassification: 'discover',
      qualityScore: 40,
      shortSummary: 'Accepted summary',
    };
    const qb = queryBuilder(analysis);
    const repo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const taxonomyLinks = { find: jest.fn().mockResolvedValue([]) };
    const service = new PublicArticlesService(repo as never, taxonomyLinks as never);

    await expect(service.findOne(article.id)).resolves.toEqual(
      expect.objectContaining({ id: article.id }),
    );
    expect(
      qb.andWhere.mock.calls.some(([sql]: [string]) => String(sql).includes('qualityScore')),
    ).toBe(false);
  });

  it('requires completed, non-invalidated analysis while retaining article and source guards', async () => {
    const qb = queryBuilder(null);
    const repo = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
    const service = new PublicArticlesService(repo as never, { find: jest.fn() } as never);

    await expect(service.findOne('article-1')).rejects.toThrow(
      'Public article article-1 not found',
    );
    expect(qb.where).toHaveBeenCalledWith('analysis.fullAnalysisAt IS NOT NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('analysis.invalidatedAt IS NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('a.status = :status', { status: 'analyzed' });
    expect(qb.andWhere).toHaveBeenCalledWith('a.deletedAt IS NULL');
    expect(qb.andWhere).toHaveBeenCalledWith('source.deletedAt IS NULL');
  });
});
