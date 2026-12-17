import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { ContentClassification } from '../../ai-analysis/entities/article-analysis.entity';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { PreviewFeedDto } from '../dto/preview-feed.dto';
import { PublicFeedPreviewService } from './public-feed-preview.service';

function buildQb(result: unknown[]) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'select',
    'innerJoin',
    'where',
    'andWhere',
    'take',
    'orderBy',
    'addOrderBy',
    'groupBy',
    'limit',
  ])
    qb[method] = jest.fn().mockReturnValue(qb);
  qb.getMany = jest.fn().mockResolvedValue(result);
  qb.getRawOne = jest.fn().mockResolvedValue(undefined);
  return qb;
}

const technologyId = '00000000-0000-4000-8000-000000000001';
const interestId = '00000000-0000-4000-8000-000000000002';
const interestId2 = '00000000-0000-4000-8000-000000000003';
const interestId3 = '00000000-0000-4000-8000-000000000004';
const technology = { id: technologyId, kind: TechnologyInterestKind.TECHNOLOGY, name: 'Postgres' };
const interest = { id: interestId, kind: TechnologyInterestKind.INTEREST, name: 'Operations' };
const interest2 = { id: interestId2, kind: TechnologyInterestKind.INTEREST, name: 'Reliability' };
const interest3 = { id: interestId3, kind: TechnologyInterestKind.INTEREST, name: 'Databases' };

type PreviewAnalysisFixture = {
  articleId: string;
  article: { publishedAt: Date };
};

function analysis(id: string, overrides: Record<string, unknown> = {}) {
  return {
    articleId: id,
    id: `analysis-${id}`,
    shortSummary: 'summary',
    displayHeadline: 'A useful update',
    whyItMatters: 'matters',
    qualityScore: 80,
    contentClassification: ContentClassification.BOTH,
    affectedTechnology: 'Postgres',
    protectContent: { summary: 'fix', evidence: ['migration evidence'], actions: ['upgrade'] },
    article: {
      id,
      sourceId: 'source-1',
      title: `Title ${id}`,
      url: `https://example.com/${id}`,
      publishedAt: new Date('2026-07-25T10:00:00.000Z'),
      status: ArticleStatus.ANALYZED,
      source: { id: 'source-1', name: 'Source', eligibleDirections: ['discover', 'protect'] },
    },
    ...overrides,
  } as any;
}

describe('PublicFeedPreviewService', () => {
  let service: PublicFeedPreviewService;
  const analysisRepo = { createQueryBuilder: jest.fn() };
  const linkRepo = { find: jest.fn() };
  const taxonomy = { findByIds: jest.fn() };
  const stats = { get: jest.fn() };
  const scorer = new RelevanceScoringService();

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-25T12:00:00.000Z'));
    jest.clearAllMocks();
    taxonomy.findByIds.mockResolvedValue([technology]);
    linkRepo.find.mockResolvedValue([]);
    stats.get.mockResolvedValue({ period: 'Last 24h', selectedForRadar: 0 });
    service = new PublicFeedPreviewService(
      analysisRepo as any,
      linkRepo as any,
      taxonomy as any,
      scorer,
      stats as any,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('returns a legitimate empty response without selected taxonomy', async () => {
    await expect(service.preview({})).resolves.toMatchObject({
      data: [],
      meta: { selectedForRadar: 0 },
    });
    expect(analysisRepo.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('selects exact Protect technology with evidence and exposes SignalCard fields', async () => {
    const row = analysis('protect');
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([row]));
    linkRepo.find.mockResolvedValue([
      { articleId: 'protect', technologyInterestId: technologyId, technologyInterest: technology },
    ]);
    const result = await service.preview({ technologyInterestIds: [technologyId] });
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      direction: 'protect',
      displayHeadline: 'A useful update',
      affectedTechnology: 'Postgres',
      protectContent: row.protectContent,
    });
  });

  it.each([
    ['wrong affected technology', { affectedTechnology: 'Redis' }],
    ['similar technology name', { affectedTechnology: 'PostgreSQL-compatible' }],
    ['missing evidence', { protectContent: { summary: 'fix', evidence: [], actions: [] } }],
  ])('does not treat %s as exact Protect eligibility', async (_label, overrides) => {
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([analysis('not-protect', overrides)]));
    linkRepo.find.mockResolvedValue([
      {
        articleId: 'not-protect',
        technologyInterestId: technologyId,
        technologyInterest: technology,
      },
    ]);
    await expect(service.preview({ technologyInterestIds: [technologyId] })).resolves.toMatchObject(
      {
        data: [{ direction: 'discover' }],
      },
    );
  });

  it('keeps a valid BOTH item in Protect even when Discover scores higher', async () => {
    taxonomy.findByIds.mockResolvedValue([technology, interest, interest2, interest3]);
    const row = analysis('both');
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([row]));
    linkRepo.find.mockResolvedValue([
      { articleId: 'both', technologyInterestId: technologyId, technologyInterest: technology },
      { articleId: 'both', technologyInterestId: interestId, technologyInterest: interest },
      { articleId: 'both', technologyInterestId: interestId2, technologyInterest: interest2 },
      { articleId: 'both', technologyInterestId: interestId3, technologyInterest: interest3 },
    ]);
    const result = await service.preview({
      technologyInterestIds: [technologyId, interestId, interestId2, interestId3],
    });
    expect(result.data.map((item) => item.direction)).toEqual(['protect']);
    expect(new Set(result.data.map((item) => item.articleId)).size).toBe(result.data.length);
  });

  it('returns 30 strong Discover articles plus one weaker exact Protect article', async () => {
    taxonomy.findByIds.mockResolvedValue([technology, interest]);
    const discoverRows = Array.from({ length: 30 }, (_, index) =>
      analysis(`discover-${index}`, {
        contentClassification: ContentClassification.DISCOVER,
        affectedTechnology: null,
        protectContent: null,
      }),
    );
    const protectRow = analysis('weaker-protect', {
      qualityScore: 10,
      contentClassification: ContentClassification.BOTH,
    });
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([...discoverRows, protectRow]));
    linkRepo.find.mockResolvedValue([
      ...discoverRows.map((row) => ({
        articleId: row.articleId,
        technologyInterestId: interestId,
        technologyInterest: interest,
      })),
      {
        articleId: protectRow.articleId,
        technologyInterestId: technologyId,
        technologyInterest: technology,
      },
    ]);

    const result = await service.preview({ technologyInterestIds: [technologyId, interestId] });
    expect(result.data).toHaveLength(31);
    expect(result.data.filter((item) => item.direction === 'discover')).toHaveLength(30);
    expect(result.data.filter((item) => item.direction === 'protect')).toHaveLength(1);
    expect(result.data.find((item) => item.articleId === protectRow.articleId)?.direction).toBe(
      'protect',
    );
  });

  it('allows an interest-only Discover result without Protect evidence or technology', async () => {
    taxonomy.findByIds.mockResolvedValue([interest]);
    const row = analysis('interest-only', {
      affectedTechnology: null,
      protectContent: null,
    });
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([row]));
    linkRepo.find.mockResolvedValue([
      { articleId: row.articleId, technologyInterestId: interestId, technologyInterest: interest },
    ]);

    const result = await service.preview({ technologyInterestIds: [interestId] });
    expect(result.data).toMatchObject([{ articleId: row.articleId, direction: 'discover' }]);
  });

  it('rejects Protect when selected Redis and Postgres link Postgres but affectedTechnology is Redis', async () => {
    const redis = {
      id: '00000000-0000-4000-8000-000000000005',
      kind: TechnologyInterestKind.TECHNOLOGY,
      name: 'Redis',
    };
    taxonomy.findByIds.mockResolvedValue([redis, technology]);
    const row = analysis('wrong-selected-technology', {
      contentClassification: ContentClassification.PROTECT,
      affectedTechnology: 'Redis',
    });
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([row]));
    linkRepo.find.mockResolvedValue([
      {
        articleId: row.articleId,
        technologyInterestId: technologyId,
        technologyInterest: technology,
      },
    ]);

    const result = await service.preview({ technologyInterestIds: [redis.id, technologyId] });
    expect(result.data).toEqual([]);
  });

  it('rejects invalid, future, reversed, and out-of-window dates', async () => {
    for (const dto of [
      { dateFrom: '2026-02-30' },
      { dateFrom: '2026-07-26' },
      { dateFrom: '2026-07-20', dateTo: '2026-07-19' },
      { dateFrom: '2026-06-25' },
    ]) {
      await expect(
        service.preview({ ...dto, technologyInterestIds: [technologyId] } as PreviewFeedDto),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('selects the newest eligible UTC day before applying direction caps', async () => {
    const newer = analysis('newer') as PreviewAnalysisFixture;
    newer.article.publishedAt = new Date('2026-07-24T10:00:00.000Z');
    const older = analysis('older') as PreviewAnalysisFixture;
    older.article.publishedAt = new Date('2026-07-23T10:00:00.000Z');
    const latestDayQuery = buildQb([]);
    latestDayQuery.getRawOne.mockResolvedValue({ publishedAt: '2026-07-24T10:00:00.000Z' });
    analysisRepo.createQueryBuilder
      .mockImplementationOnce(() => latestDayQuery)
      .mockReturnValueOnce(buildQb([newer, older]));
    linkRepo.find.mockResolvedValue([
      {
        articleId: newer.articleId,
        technologyInterestId: technologyId,
        technologyInterest: technology,
      },
      {
        articleId: older.articleId,
        technologyInterestId: technologyId,
        technologyInterest: technology,
      },
    ]);

    const result = await service.preview({
      technologyInterestIds: [technologyId],
      latestAvailableDay: true,
    });

    expect(result.selectedDate).toBe('2026-07-24');
    expect(result.data.map((item) => item.articleId)).toEqual(['newer']);
  });

  it('returns null selectedDate when latest mode has no eligible publications', async () => {
    const latestDayQuery = buildQb([]);
    latestDayQuery.getRawOne.mockResolvedValue(undefined);
    analysisRepo.createQueryBuilder.mockReturnValue(latestDayQuery);
    await expect(
      service.preview({ technologyInterestIds: [technologyId], latestAvailableDay: true }),
    ).resolves.toMatchObject({ data: [], selectedDate: null });
  });

  it('rejects latest mode combined with explicit dates', async () => {
    await expect(
      service.preview({
        technologyInterestIds: [technologyId],
        latestAvailableDay: true,
        dateTo: '2026-07-25',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('allows an explicit historical single-day request but keeps older ranges bounded', async () => {
    analysisRepo.createQueryBuilder.mockReturnValue(buildQb([]));
    await expect(
      service.preview({
        technologyInterestIds: [technologyId],
        dateFrom: '2025-01-01',
        dateTo: '2025-01-01',
      }),
    ).resolves.toMatchObject({ data: [], selectedDate: null });
    await expect(
      service.preview({
        technologyInterestIds: [technologyId],
        dateFrom: '2025-01-01',
        dateTo: '2025-01-02',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('bounds taxonomy input and candidate overflow before scoring', async () => {
    await expect(
      service.preview({ technologyInterestIds: Array.from({ length: 501 }, (_, i) => `id-${i}`) }),
    ).rejects.toThrow(BadRequestException);
    analysisRepo.createQueryBuilder.mockReturnValue(
      buildQb(Array.from({ length: 5001 }, (_, i) => analysis(`row-${i}`))),
    );
    await expect(service.preview({ technologyInterestIds: [technologyId] })).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(linkRepo.find).not.toHaveBeenCalled();
  });

  it('does not read or write preview cache and applies the strict UTC window', async () => {
    const qb = buildQb([]);
    analysisRepo.createQueryBuilder.mockReturnValue(qb);
    await service.preview({ technologyInterestIds: [technologyId] });
    expect(qb.take).toHaveBeenCalledWith(5001);
    expect(qb.andWhere).toHaveBeenCalledWith(
      'a.publishedAt < :toDate',
      expect.objectContaining({ toDate: new Date('2026-07-26T00:00:00.000Z') }),
    );
  });
});
