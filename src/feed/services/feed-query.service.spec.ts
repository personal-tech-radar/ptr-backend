import { FeedQueryService } from './feed-query.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { DigestDirection } from '../../digest/entities/digest-item.entity';
import { ArticleMaterialType } from '../../ai-analysis/entities/article-analysis.entity';
import { SourceDirection, SourceRole } from '../../sources/entities/source.entity';
import { resolveDirection } from '../../scoring/scoring.types';

describe('FeedQueryService', () => {
  it('skips analyses with no allowed direction instead of dereferencing an undefined score', async () => {
    const computeScore = jest.fn();
    const service = new FeedQueryService(
      {} as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { buildProfile: jest.fn().mockResolvedValue({}) } as any,
      { computeScore } as any,
      {} as any,
    );

    const result = await (service as any).scoreCandidates(
      'user-1',
      [
        {
          articleId: 'rejected',
          contentClassification: 'rejected',
          article: { sourceId: 'source-1' },
        },
      ],
      false,
    );

    expect(result).toEqual([]);
    expect(computeScore).not.toHaveBeenCalled();
  });

  it('resolves direction through the shared feed resolver before scoring and capping', () => {
    const base = {
      article: {
        title: 'Release notes for the platform',
        source: {
          role: SourceRole.OPERATIONAL,
          eligibleDirections: [SourceDirection.DISCOVER, SourceDirection.PROTECT],
        },
      },
      shortSummary: 'A new platform capability is available.',
      tags: [],
      securityData: null,
      materialType: ArticleMaterialType.ARTICLE,
      releaseData: null,
    } as any;

    expect(resolveDirection(base)).toBe(DigestDirection.PROTECT);
    expect(
      resolveDirection({
        ...base,
        article: {
          ...base.article,
          source: { role: SourceRole.EDITORIAL, eligibleDirections: [SourceDirection.PROTECT] },
        },
      }),
    ).toBe(DigestDirection.PROTECT);
    expect(
      resolveDirection({
        ...base,
        article: {
          ...base.article,
          source: { role: SourceRole.EDITORIAL, eligibleDirections: [SourceDirection.DISCOVER] },
        },
        materialType: ArticleMaterialType.RELEASE_NOTES,
      }),
    ).toBe(DigestDirection.DISCOVER);
  });

  it('builds a taxonomy-scored flat feed without legacy stream repositories', async () => {
    const analysisQb: any = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([
        {
          articleId: 'article-1',
          shortSummary: 'summary',
          whyItMatters: 'This matters to platform teams.',
          article: {
            id: 'article-1',
            sourceId: 'source-1',
            title: 'Title',
            url: 'https://example.com/article-1',
            publishedAt: new Date('2026-11-23T10:00:00Z'),
            status: ArticleStatus.ANALYZED,
            source: { id: 'source-1', name: 'Source' },
          },
        },
      ]),
    };
    const analysisRepo = { createQueryBuilder: jest.fn().mockReturnValue(analysisQb) };
    const taxonomyRepo = { find: jest.fn().mockResolvedValue([]) };
    const sourceRepo = { find: jest.fn().mockResolvedValue([]) };
    const savedRepo = { createQueryBuilder: jest.fn() };
    const service = new FeedQueryService(
      analysisRepo as any,
      taxonomyRepo as any,
      sourceRepo as any,
      savedRepo as any,
      { findByIds: jest.fn().mockResolvedValue([]) } as any,
      { findById: jest.fn().mockResolvedValue({ id: 'user-1', timezone: 'UTC' }) } as any,
      { buildProfile: jest.fn().mockResolvedValue({ technologyInterestIds: [] }) } as any,
      {
        computeScore: jest.fn().mockReturnValue({ eligible: true, score: 50, breakdown: {} }),
      } as any,
      {
        findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map([['article-1', 'link-1']])),
      } as any,
    );
    const result = await service.getFeed('user-1', { days: 1, beforeDate: '2026-11-23' });
    expect(result.days[0].articles[0].articleId).toBe('article-1');
    expect(result.days[0].articles[0].whyItMatters).toBe('This matters to platform teams.');
    expect(result.days[0].articles[0].direction).toBe(DigestDirection.DISCOVER);
    expect(analysisQb.andWhere).toHaveBeenCalledWith('a.status = :status', {
      status: ArticleStatus.ANALYZED,
    });
    expect(
      analysisQb.andWhere.mock.calls.some(([sql]: [string]) => sql.includes('preScreenIsRelevant')),
    ).toBe(false);
  });

  it('scores and renders an ordinary Protect-only source as Protect', async () => {
    const analysis = {
      articleId: 'protect-only-article',
      shortSummary: 'A routine platform update.',
      tags: [],
      securityData: null,
      materialType: ArticleMaterialType.ARTICLE,
      releaseData: null,
      article: {
        id: 'protect-only-article',
        sourceId: 'source-1',
        title: 'Platform update',
        url: 'https://example.com/platform-update',
        publishedAt: new Date('2026-11-23T10:00:00Z'),
        status: ArticleStatus.ANALYZED,
        source: {
          id: 'source-1',
          name: 'Protect source',
          eligibleDirections: [SourceDirection.PROTECT],
        },
      },
    };
    const analysisQb: any = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([analysis]),
    };
    const scoredDirections: DigestDirection[] = [];
    const service = new FeedQueryService(
      { createQueryBuilder: jest.fn().mockReturnValue(analysisQb) } as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      { createQueryBuilder: jest.fn() } as any,
      { findByIds: jest.fn().mockResolvedValue([]) } as any,
      { findById: jest.fn().mockResolvedValue({ id: 'user-1', timezone: 'UTC' }) } as any,
      { buildProfile: jest.fn().mockResolvedValue({ technologyInterestIds: [] }) } as any,
      {
        computeScore: jest.fn((_candidate, _profile, direction) => {
          scoredDirections.push(direction);
          return { eligible: true, score: 50, breakdown: { direction } };
        }),
      } as any,
      { findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map()) } as any,
    );

    const result = await service.getFeed('user-1', { days: 1, beforeDate: '2026-11-23' });

    expect(scoredDirections).toEqual([DigestDirection.PROTECT]);
    expect(result.days[0].articles[0].direction).toBe(DigestDirection.PROTECT);
  });

  it('returns every saved article across dates without date filters or a day cap', async () => {
    const savedAnalyses = Array.from({ length: 101 }, (_, index) => ({
      articleId: `saved-${index}`,
      shortSummary: 'saved summary',
      contentClassification: 'discover',
      article: {
        id: `saved-${index}`,
        sourceId: 'source-1',
        title: `Saved ${index}`,
        url: `https://example.com/saved-${index}`,
        publishedAt: new Date(index === 100 ? '2020-01-01T10:00:00Z' : '2026-11-23T10:00:00Z'),
        status: ArticleStatus.ANALYZED,
        source: { id: 'source-1', name: 'Source' },
      },
    }));
    const savedQb: any = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest
        .fn()
        .mockResolvedValue(savedAnalyses.map((analysis) => ({ articleId: analysis.articleId }))),
    };
    const analysisQb: any = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(savedAnalyses),
    };
    const savedRepo = { createQueryBuilder: jest.fn().mockReturnValue(savedQb) };
    const analysisRepo = { createQueryBuilder: jest.fn().mockReturnValue(analysisQb) };
    const service = new FeedQueryService(
      analysisRepo as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      {} as any,
      savedRepo as any,
      { findByIds: jest.fn() } as any,
      { findById: jest.fn().mockResolvedValue({ id: 'user-1', timezone: 'UTC' }) } as any,
      { buildProfile: jest.fn().mockResolvedValue({ technologyInterestIds: [] }) } as any,
      {
        computeScore: jest.fn().mockReturnValue({
          eligible: true,
          score: 50,
          breakdown: { direction: DigestDirection.DISCOVER },
        }),
      } as any,
      { findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map()) } as any,
    );

    const result = await service.getFeed('user-1', {
      saved: true,
      days: 1,
      dateFrom: '2026-11-23',
      dateTo: '2026-11-23',
    });

    expect(savedQb.andWhere).not.toHaveBeenCalledWith(
      expect.stringContaining('publishedAt'),
      expect.anything(),
    );
    expect(result.days.reduce((total, day) => total + day.articles.length, 0)).toBe(101);
    expect(result.days.some((day) => day.date === '2020-01-01')).toBe(true);
  });
});
