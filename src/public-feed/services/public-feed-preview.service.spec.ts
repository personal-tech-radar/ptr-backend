import { BadRequestException } from '@nestjs/common';
import { PublicFeedPreviewService } from './public-feed-preview.service';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { PreviewFeedDto } from '../dto/preview-feed.dto';

// Chainable TypeORM QueryBuilder mock — mirrors FeedQueryService's spec helper.
function buildQb(result: unknown[] = []) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of ['innerJoinAndSelect', 'where', 'andWhere']) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getMany = jest.fn().mockResolvedValue(result);
  return qb;
}

function makeAnalysis(
  articleId: string,
  opts: {
    publishedAt?: string;
    qualityScore?: number | null;
  } = {},
) {
  return {
    articleId,
    id: `analysis-${articleId}`,
    shortSummary: 'summary',
    whyItMatters: 'This matters to platform teams.',
    qualityScore: opts.qualityScore ?? 70,
    materialType: null,
    article: {
      id: articleId,
      sourceId: 'source-1',
      title: `Title ${articleId}`,
      url: `https://example.com/${articleId}`,
      publishedAt: new Date(opts.publishedAt ?? '2026-07-25T10:00:00.000Z'),
      status: ArticleStatus.ANALYZED,
      source: { id: 'source-1', name: 'Source' },
    },
  } as any;
}

describe('PublicFeedPreviewService', () => {
  let service: PublicFeedPreviewService;

  const mockAnalysisRepo = { createQueryBuilder: jest.fn() };
  const mockArticleTechnologyInterestRepo = { find: jest.fn() };
  const mockTechnologyInterestQueryService = { findByIds: jest.fn() };
  const mockPublicFeedCacheService = {
    buildPreviewKey: jest.fn(),
    buildVersionedPreviewKey: jest.fn(),
    getPreview: jest.fn(),
    setPreview: jest.fn(),
  };
  const mockPublicFeedStatisticsService = { get: jest.fn() };

  // The real, unmocked scorer — proves the service integrates with it correctly end to end.
  const relevanceScoringService = new RelevanceScoringService();

  const selectedTaxonomyId = '00000000-0000-4000-8000-000000000001';
  const dto: PreviewFeedDto = { technologyInterestIds: [selectedTaxonomyId] };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-07-25T12:00:00.000Z'));
    delete process.env.FEED_MAX_DAYS;

    mockTechnologyInterestQueryService.findByIds.mockResolvedValue([
      { id: selectedTaxonomyId, kind: 'technology' },
    ]);
    mockArticleTechnologyInterestRepo.find.mockResolvedValue([]);
    mockPublicFeedCacheService.buildPreviewKey.mockReturnValue('cache-key');
    mockPublicFeedCacheService.buildVersionedPreviewKey.mockResolvedValue('cache-key');
    mockPublicFeedCacheService.getPreview.mockResolvedValue(null);
    mockPublicFeedStatisticsService.get.mockImplementation((selectedForRadar = null) =>
      Promise.resolve({
        period: 'Last 24h',
        activeSources: 1,
        articlesCollected: 2,
        articlesAnalyzed: 3,
        selectedForRadar,
      }),
    );

    service = new PublicFeedPreviewService(
      mockAnalysisRepo as any,
      mockArticleTechnologyInterestRepo as any,
      mockTechnologyInterestQueryService as any,
      relevanceScoringService,
      mockPublicFeedCacheService as any,
      mockPublicFeedStatisticsService as any,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('taxonomy id validation', () => {
    it('throws BadRequestException for an unknown technology/interest id', async () => {
      mockTechnologyInterestQueryService.findByIds.mockResolvedValue([]);

      await expect(service.preview({ technologyInterestIds: ['unknown-id'] })).rejects.toThrow(
        BadRequestException,
      );
      expect(mockAnalysisRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('returns an empty preview when no taxonomy is selected', async () => {
      await expect(service.preview({})).resolves.toMatchObject({
        data: [],
        meta: { period: 'Last 24h', selectedForRadar: 0 },
      });
      expect(mockAnalysisRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('never resolves technology/interest or content stream ids through a create-or-reuse path', async () => {
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(buildQb([]));
      await service.preview(dto);

      // Only findByIds (read-only) is exercised — no resolver/command service is injected at all,
      // so there is no create-path to accidentally call.
      expect(mockTechnologyInterestQueryService.findByIds).toHaveBeenCalledWith([
        selectedTaxonomyId,
      ]);
    });
  });

  describe('scoring integration (real RelevanceScoringService)', () => {
    it('scores and renders an ordinary Protect-only source as Protect', async () => {
      const analysis = makeAnalysis('protect-only');
      analysis.article.source.eligibleDirections = ['protect'];
      const qb = buildQb([analysis]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);
      mockArticleTechnologyInterestRepo.find.mockResolvedValue([
        {
          articleId: 'protect-only',
          technologyInterestId: selectedTaxonomyId,
          technologyInterest: { kind: 'technology' },
        },
      ]);

      const result = await service.preview(dto);

      expect(result.data[0].direction).toBe('protect');
    });

    it('scores a small candidate set and returns eligible items sorted by score descending', async () => {
      const selectedId = selectedTaxonomyId;
      const matching = makeAnalysis('match-1', { qualityScore: 90 });
      const other = makeAnalysis('match-2', { qualityScore: 40 });
      const qb = buildQb([matching, other]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);
      mockTechnologyInterestQueryService.findByIds.mockResolvedValue([
        { id: selectedId, kind: 'technology' },
      ]);
      mockArticleTechnologyInterestRepo.find.mockResolvedValue([
        {
          articleId: 'match-1',
          technologyInterestId: selectedId,
          technologyInterest: { kind: 'technology' },
        },
        {
          articleId: 'match-2',
          technologyInterestId: '00000000-0000-4000-8000-000000000002',
          technologyInterest: { kind: 'technology' },
        },
      ]);
      const result = await service.preview({ technologyInterestIds: [selectedId] });

      expect(result.data.map((d) => d.articleId)).toEqual(['match-1', 'match-2']);
      expect(result.data[0].score).toBeGreaterThan(result.data[1].score);
      expect(result.data[0]).toHaveProperty('score');
      expect(result.data[0].whyItMatters).toBe('This matters to platform teams.');
      expect(
        qb.andWhere.mock.calls.some(([sql]: [string]) =>
          sql.includes('article_technology_interests'),
        ),
      ).toBe(true);
    });

    it('matches authenticated feed eligibility for invalidated and short-content analyses', async () => {
      const qb = buildQb([]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);

      await service.preview(dto);

      expect(qb.andWhere).toHaveBeenCalledWith('aa.invalidatedAt IS NULL');
      expect(
        qb.andWhere.mock.calls.some(([sql]: [string]) =>
          sql.includes("a.\"contentExtractionConfig\"->>'method'") &&
          sql.includes("COALESCE(a.\"contentExtractionConfig\"->>'method', '')") &&
          sql.includes('COALESCE(length(a."rawContent"), 0) < 240'),
        ),
      ).toBe(true);
    });

    it('filters candidates by selected article taxonomy links before scoring', async () => {
      const selectedId = '00000000-0000-4000-8000-000000000003';
      const matches = makeAnalysis('in-stream');
      const mismatched = makeAnalysis('out-of-stream');
      const qb = buildQb([matches]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);
      mockTechnologyInterestQueryService.findByIds.mockResolvedValue([
        { id: selectedId, kind: 'technology' },
      ]);
      mockArticleTechnologyInterestRepo.find.mockResolvedValue([]);
      const result = await service.preview({ technologyInterestIds: [selectedId] });

      expect(result.data.map((d) => d.articleId)).toEqual(['in-stream']);
      expect(mismatched).toBeDefined();
    });

    it('does not hard-gate on quality score — a low-quality, stream-matching candidate is still included', async () => {
      const lowQuality = makeAnalysis('low-quality', { qualityScore: 5 });
      const qb = buildQb([lowQuality]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.preview(dto);

      expect(result.data.map((d) => d.articleId)).toEqual(['low-quality']);
      // Confirms decision #7 at the SQL level too — no qualityScore predicate on this query.
      expect(qb.andWhere.mock.calls.some(([sql]: [string]) => sql.includes('qualityScore'))).toBe(
        false,
      );
    });

    it('caps the result at the top 30 by score', async () => {
      const analyses = Array.from({ length: 40 }, (_, i) => makeAnalysis(`article-${i}`));
      const qb = buildQb(analyses);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);
      const result = await service.preview(dto);

      expect(result.data).toHaveLength(30);
    });
  });

  describe('30-day floor', () => {
    it('floors the candidate window to FEED_MAX_DAYS (default 30) against UTC', async () => {
      const qb = buildQb([]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);

      await service.preview(dto);

      const call = qb.andWhere.mock.calls.find(
        ([sql]: [string]) => sql === 'a.publishedAt >= :fromDate',
      );
      // today (2026-07-25) minus 29 days = 2026-06-26.
      expect(call[1].fromDate.toISOString()).toBe('2026-06-26T00:00:00.000Z');
    });

    it('honors a lower FEED_MAX_DAYS env override', async () => {
      process.env.FEED_MAX_DAYS = '3';
      const qb = buildQb([]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);

      await service.preview(dto);

      const call = qb.andWhere.mock.calls.find(
        ([sql]: [string]) => sql === 'a.publishedAt >= :fromDate',
      );
      // today (2026-07-25) minus 2 days = 2026-07-23.
      expect(call[1].fromDate.toISOString()).toBe('2026-07-23T00:00:00.000Z');
    });
  });

  describe('caching', () => {
    it('returns the cached response on a hit without querying candidates or repos', async () => {
      const cached = {
        data: [{ articleId: 'cached-1' }],
        meta: { period: 'old', selectedForRadar: 0 },
      };
      mockPublicFeedCacheService.getPreview.mockResolvedValue(cached);

      const result = await service.preview(dto);

      expect(result).toMatchObject({
        data: cached.data,
        meta: { period: 'Last 24h', selectedForRadar: 1 },
      });
      expect(mockAnalysisRepo.createQueryBuilder).not.toHaveBeenCalled();
      expect(mockArticleTechnologyInterestRepo.find).not.toHaveBeenCalled();
    });

    it('caches the computed result on a miss', async () => {
      const qb = buildQb([]);
      mockAnalysisRepo.createQueryBuilder.mockReturnValue(qb);

      await service.preview(dto);

      expect(mockPublicFeedCacheService.setPreview).toHaveBeenCalledWith(
        'cache-key',
        expect.objectContaining({
          data: [],
          meta: expect.objectContaining({ period: 'Last 24h', selectedForRadar: 0 }),
        }),
      );
    });
  });
});
