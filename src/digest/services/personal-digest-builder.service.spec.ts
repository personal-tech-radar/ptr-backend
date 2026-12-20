import { DigestDirection } from '../entities/digest-item.entity';
import { DigestStatus, DigestType } from '../entities/digest.entity';
import {
  ContentClassification,
  ArticleMaterialType,
} from '../../ai-analysis/entities/article-analysis.entity';
import { PersonalDigestBuilderService } from './personal-digest-builder.service';
import { ArticleStatus } from '../../articles/entities/article.entity';

const analysis = (
  id: string,
  classification = ContentClassification.DISCOVER,
  extra: any = {},
) => ({
  articleId: id,
  contentClassification: classification,
  displayHeadline: `Headline ${id}`,
  shortSummary: 'short',
  longSummary: 'long',
  whyItMatters: 'matters',
  practicalValue: 'value',
  relevanceScore: 80,
  qualityScore: 80,
  finalScore: 80,
  fullAnalysisAt: new Date('2026-12-14T13:00:00Z'),
  invalidatedAt: null,
  protectContent: null,
  materialType: ArticleMaterialType.ARTICLE,
  releaseData: null,
  article: {
    id,
    title: `Title ${id}`,
    sourceId: 'source',
    publishedAt: new Date('2026-12-14T12:00:00Z'),
    source: { role: 'specialist', eligibleDirections: null },
  },
  ...extra,
});

function makeService() {
  const analysisQueryBuilder = {
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const analysisRepo = {
    createQueryBuilder: jest.fn(() => analysisQueryBuilder),
    find: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  const digestRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((v) => v),
    save: jest.fn((v) => Promise.resolve({ ...v, id: 'digest' })),
  };
  const digestItemRepo = {
    create: jest.fn((v) => v),
    save: jest.fn().mockResolvedValue(undefined),
    find: jest.fn().mockResolvedValue([]),
  };
  const deliveryFactRepo = { find: jest.fn().mockResolvedValue([]) };
  const permanentActionService = {
    findOrCreateBatch: jest.fn().mockResolvedValue(new Map()),
    buildUrl: jest.fn((id) => (id ? `/action/${id}` : '')),
  };
  const batch = {
    assemblePersonalDigest: jest
      .fn()
      .mockResolvedValue({ discoverArticleIds: [], protectArticleIds: [], intro: '' }),
  };
  const service = new PersonalDigestBuilderService(
    analysisRepo as any,
    { find: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } as any,
    { count: jest.fn().mockResolvedValue(0) } as any,
    { find: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } as any,
    { find: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) } as any,
    {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawOne: jest.fn().mockResolvedValue({ sources: '0', publications: '0' }),
      })),
    } as any,
    digestRepo as any,
    digestItemRepo as any,
    { buildProfile: jest.fn().mockResolvedValue({}) } as any,
    {
      computeScore: jest.fn().mockReturnValue({ eligible: true, score: 80, breakdown: {} }),
    } as any,
    { findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map()) } as any,
    permanentActionService as any,
    batch as any,
    {
      renderHtml: jest.fn().mockReturnValue('html'),
      renderText: jest.fn().mockReturnValue('text'),
    } as any,
    { increment: jest.fn() } as any,
    { findSelectedByUser: jest.fn().mockResolvedValue([]) } as any,
    deliveryFactRepo as any,
  );
  jest.spyOn(service as any, 'assembleDigestBatch').mockResolvedValue({ items: [], intro: '' });
  return {
    service,
    digestRepo,
    digestItemRepo,
    analysisRepo,
    analysisQueryBuilder,
    permanentActionService,
    batch,
    deliveryFactRepo,
  };
}

describe('PersonalDigestBuilderService global classification and batch contract', () => {
  it('persists a FAILED digest when batch assembly throws and does not publish partial content', async () => {
    const { service, digestRepo, batch } = makeService();
    (service as any).assembleDigestBatch.mockRestore();
    const assemblyError = new Error('provider unavailable');
    jest.spyOn(service as any, 'assembleDigestBatch').mockRejectedValueOnce(assemblyError);
    digestRepo.save.mockImplementation(async (value: any) => ({ ...value, id: 'failed-digest' }));

    await expect(
      service.buildForUser(
        { id: 'u', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-12-15',
      ),
    ).rejects.toThrow('provider unavailable');
    expect(batch.assemblePersonalDigest).not.toHaveBeenCalled();
    expect(digestRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u',
        type: DigestType.DAILY,
        periodKey: 'daily:2026-12-15',
        status: DigestStatus.FAILED,
      }),
    );
  });

  it('returns an existing FAILED digest without another assembly or provider call', async () => {
    const { service, digestRepo, batch } = makeService();
    const failed = { id: 'failed-digest', status: DigestStatus.FAILED, type: DigestType.DAILY };
    digestRepo.findOne.mockResolvedValue(failed);

    await expect(
      service.buildForUser(
        { id: 'u', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-12-15',
      ),
    ).resolves.toBe(failed);
    expect(batch.assemblePersonalDigest).not.toHaveBeenCalled();
    expect(digestRepo.save).not.toHaveBeenCalled();
  });

  it('returns an existing digest idempotently without AI or persistence work', async () => {
    const { service, digestRepo, batch } = makeService();
    const existing = { id: 'existing', status: DigestStatus.DRAFT };
    digestRepo.findOne.mockResolvedValue(existing);
    await expect(
      service.buildForUser(
        { id: 'u', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-12-15',
      ),
    ).resolves.toBe(existing);
    expect(batch.assemblePersonalDigest).not.toHaveBeenCalled();
    expect(digestRepo.save).not.toHaveBeenCalled();
  });

  it('keeps an administrator preview on the requested local calendar date', () => {
    const { service } = makeService();
    expect(
      (service as any).subjectFor(
        DigestType.DAILY,
        new Date('2026-12-07T20:00:00Z'),
        'Asia/Tbilisi',
        undefined,
        '2026-12-07',
      ),
    ).toBe('Daily Digest / 2026.12.07');
  });

  it('persists an empty scheduled Daily and does not invoke personal AI when there are no candidates', async () => {
    const { service, batch, digestRepo } = makeService();
    const result = await service.buildForUser(
      { id: 'u', timezone: 'UTC' } as any,
      DigestType.DAILY,
      'daily:2026-12-15',
    );
    expect(result.status).toBe(DigestStatus.SKIPPED_EMPTY);
    expect(batch.assemblePersonalDigest).not.toHaveBeenCalled();
    expect(digestRepo.save).toHaveBeenCalled();
  });

  it('passes full global analysis context and makes exactly one bounded batch call', async () => {
    const { service, batch } = makeService();
    (service as any).assembleDigestBatch.mockRestore();
    const item = analysis('a1', ContentClassification.BOTH, {
      protectContent: { evidence: ['exact evidence'], actions: ['check'], summary: 'grounded' },
    });
    batch.assemblePersonalDigest.mockResolvedValue({
      discoverArticleIds: ['a1'],
      protectArticleIds: [],
      intro: 'Intro.',
    });
    const selected = [
      {
        candidate: {
          analysis: item,
          technologyInterestIds: [],
          technologyIds: [],
          interestIds: [],
        },
        result: { eligible: true, score: 90, breakdown: {} },
        direction: DigestDirection.DISCOVER,
        isCandidate: false,
      },
    ];
    const result = await (service as any).assembleDigestBatch(
      { id: 'u', timezone: 'UTC' },
      DigestType.DAILY,
      selected,
      3,
      new Date('2026-12-14T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
      new Map(),
    );
    expect(batch.assemblePersonalDigest).toHaveBeenCalledTimes(1);
    const [, profile, candidates, limits] = batch.assemblePersonalDigest.mock.calls[0];
    expect(profile).toEqual({ interests: [], technologies: [] });
    expect(candidates[0]).toEqual(
      expect.objectContaining({
        articleId: 'a1',
        longSummary: 'long',
        protectEvidence: ['exact evidence'],
        allowedDirections: [DigestDirection.DISCOVER],
      }),
    );
    expect(limits).toEqual({ discover: 3, protect: 3 });
    expect(result.items).toHaveLength(1);
  });

  it('uses one personal batch call for a balanced pool larger than the final six-item Daily digest', async () => {
    const { service, batch } = makeService();
    (service as any).assembleDigestBatch.mockRestore();
    batch.assemblePersonalDigest.mockResolvedValue({
      discoverArticleIds: ['a0', 'a1', 'a2'],
      protectArticleIds: ['a3', 'a4', 'a5'],
      intro: 'Balanced.',
    });
    const selected = Array.from({ length: 12 }, (_, index) => ({
      candidate: {
        analysis: analysis(`a${index}`),
        technologyInterestIds: [],
        technologyIds: [],
        interestIds: [],
      },
      result: { eligible: true, score: 100 - index, breakdown: {} },
      direction: DigestDirection.DISCOVER,
      isCandidate: false,
    }));
    const result = await (service as any).assembleDigestBatch(
      { id: 'u', timezone: 'UTC' },
      DigestType.DAILY,
      selected,
      3,
      new Date('2026-12-14T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
      new Map(),
    );
    expect(batch.assemblePersonalDigest).toHaveBeenCalledTimes(1);
    expect(batch.assemblePersonalDigest.mock.calls[0][2]).toHaveLength(12);
    expect(result.items).toHaveLength(6);
  });

  it('passes every eligible candidate to the personal batch provider', async () => {
    const { service, batch } = makeService();
    (service as any).assembleDigestBatch.mockRestore();
    const selected = Array.from({ length: 65 }, (_, index) => ({
      candidate: {
        analysis: analysis(`cap-${index}`),
        technologyInterestIds: [],
        technologyIds: [],
        interestIds: [],
      },
      result: { eligible: true, score: 100 - index, breakdown: {} },
      direction: DigestDirection.DISCOVER,
      isCandidate: false,
    }));
    await (service as any).assembleDigestBatch(
      { id: 'u', timezone: 'UTC' },
      DigestType.DAILY,
      selected,
      3,
      new Date('2026-12-14T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
      new Map(),
    );
    expect(batch.assemblePersonalDigest.mock.calls[0][2]).toHaveLength(65);
  });

  it.each([
    [ContentClassification.REJECTED, []],
    [ContentClassification.DISCOVER, [DigestDirection.DISCOVER]],
    [ContentClassification.PROTECT, [DigestDirection.PROTECT]],
  ])('maps global %s to deterministic allowed directions', (classification, expected) => {
    const { service } = makeService();
    const item = analysis(
      'a',
      classification,
      classification === ContentClassification.PROTECT ||
        classification === ContentClassification.BOTH
        ? {
            affectedTechnology: 'Postgres',
            protectContent: { evidence: ['e'], actions: [], summary: 's' },
          }
        : {},
    );
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual(expected);
  });

  it('forces operational/release material to Protect and never Discover', () => {
    const { service } = makeService();
    const item = analysis('release', ContentClassification.BOTH, {
      materialType: ArticleMaterialType.RELEASE_NOTES,
    });
    item.affectedTechnology = 'Postgres';
    item.protectContent = { evidence: ['migration'], actions: [], summary: 'grounded' };
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([
      DigestDirection.PROTECT,
    ]);
  });

  it('enforces candidate quality thresholds without weakening business criteria', () => {
    const { service } = makeService();
    const item = {
      candidate: {
        analysis: analysis('candidate', ContentClassification.DISCOVER, {
          qualityScore: 59,
          relevanceScore: 80,
        }),
      },
    };
    expect((service as any).isCandidateQualityFit(item, false)).toBe(false);
    item.candidate.analysis.qualityScore = 72;
    item.candidate.analysis.relevanceScore = 60;
    expect((service as any).isCandidateQualityFit(item, false)).toBe(true);
  });

  it('keeps historical Weekly directions and deduplicates the pool before batch capping', () => {
    const { service } = makeService();
    const scored = Array.from({ length: 14 }, (_, i) => ({
      candidate: { analysis: analysis(i < 2 ? 'duplicate' : `a${i}`) },
      result: { eligible: true, score: 100 - i, breakdown: {} },
    }));
    const directions = new Map(
      scored.map((x, i) => [
        x.candidate.analysis.articleId,
        i % 2 ? DigestDirection.PROTECT : DigestDirection.DISCOVER,
      ]),
    );
    const selected = (service as any).selectWeekly(scored, directions, 6);
    expect(selected).toHaveLength(13);
    expect(new Set(selected.map((x: any) => x.candidate.analysis.articleId)).size).toBe(13);
    expect(selected.some((x: any) => x.direction === DigestDirection.DISCOVER)).toBe(true);
    expect(selected.some((x: any) => x.direction === DigestDirection.PROTECT)).toBe(true);
  });

  it('applies the two-per-direction candidate reservation policy to the selected pool', async () => {
    const { service } = makeService();
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'Postgres' },
    ]);
    const candidates = Array.from({ length: 8 }, (_, index) => ({
      candidate: {
        analysis: analysis(
          `candidate-${index}`,
          index < 4 ? ContentClassification.DISCOVER : ContentClassification.PROTECT,
          {
            article: {
              ...analysis(`candidate-${index}`).article,
              sourceId: `candidate-${index % 4}`,
            },
            affectedTechnology: 'Postgres',
            protectContent: index < 4 ? null : { summary: 's', evidence: ['e'], actions: [] },
            qualityScore: 80,
            relevanceScore: 80,
          },
        ),
      },
      result: { eligible: true, score: 100 - index, breakdown: {} },
    }));
    (service as any).candidateRepo.find.mockResolvedValue(
      Array.from({ length: 4 }, (_, index) => ({
        activatedSourceId: `candidate-${index}`,
        status: 'verified',
      })),
    );
    (service as any).sourceRepo.find.mockResolvedValue(
      Array.from({ length: 4 }, (_, index) => ({
        id: `candidate-${index}`,
        maturity: 'candidate',
        status: 'candidate',
        enabled: true,
      })),
    );
    const selected = await (service as any).selectDaily(candidates, 3, 'u');
    const discoverCandidates = selected.filter(
      (item: any) => item.direction === DigestDirection.DISCOVER,
    );
    const protectCandidates = selected.filter(
      (item: any) => item.direction === DigestDirection.PROTECT,
    );
    expect(selected).toHaveLength(8);
    expect(discoverCandidates.length + protectCandidates.length).toBe(8);
    expect(
      new Set(discoverCandidates.map((item: any) => item.candidate.analysis.article.sourceId)).size,
    ).toBe(4);
    expect(
      new Set(protectCandidates.map((item: any) => item.candidate.analysis.article.sourceId)).size,
    ).toBe(4);
    expect(selected.every((item: any) => item.isCandidate === true)).toBe(true);
  });

  it('replaces only a weaker candidate and never displaces a stronger ordinary item', async () => {
    const { service } = makeService();
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    const ordinary = {
      candidate: { analysis: analysis('ordinary') },
      result: { eligible: true, score: 100, breakdown: {} },
    };
    const candidate = {
      candidate: {
        analysis: analysis('candidate', ContentClassification.DISCOVER, {
          article: { ...analysis('candidate').article, sourceId: 'candidate' },
        }),
      },
      result: { eligible: true, score: 80, breakdown: {} },
    };
    const selected = await (service as any).selectDaily([ordinary, candidate], 1, 'u');
    expect(selected.map((item: any) => item.candidate.analysis.articleId)).toContain('ordinary');
  });

  it('requires the exact selected technology and source-eligible direction for Protect', () => {
    const { service } = makeService();
    const item = analysis('protect', ContentClassification.PROTECT, {
      affectedTechnology: 'Postgres',
      protectContent: { summary: 's', evidence: ['exact'], actions: [] },
      article: {
        ...analysis('protect').article,
        source: { role: 'specialist', eligibleDirections: ['protect'] },
      },
    });
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([
      DigestDirection.PROTECT,
    ]);
    expect((service as any).allowedDirections(item, ['redis'])).toEqual([]);
    item.article.source.eligibleDirections = ['discover'];
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([]);
  });

  it('keeps release and CVE events out of Discover and deduplicates repeated Weekly history', () => {
    const { service } = makeService();
    const release = analysis('release', ContentClassification.BOTH, {
      materialType: ArticleMaterialType.RELEASE_NOTES,
      releaseData: { version: '1.2.3' },
      affectedTechnology: 'Postgres',
      protectContent: { summary: 'fix', evidence: ['CVE-1'], actions: [] },
    });
    expect((service as any).allowedDirections(release, ['postgres'])).toEqual([
      DigestDirection.PROTECT,
    ]);
    const scored = [1, 2, 3].map((id) => ({
      candidate: { analysis: analysis(id === 2 ? 'same' : `a${id}`) },
      result: { eligible: true, score: 90, breakdown: {} },
    }));
    const selected = (service as any).selectWeekly(
      scored,
      new Map([
        ['same', DigestDirection.DISCOVER],
        ['a1', DigestDirection.DISCOVER],
        ['a3', DigestDirection.PROTECT],
      ]),
      6,
    );
    expect(new Set(selected.map((item: any) => item.candidate.analysis.articleId)).size).toBe(
      selected.length,
    );
  });

  it('keeps short metadata-only extraction out of the candidate query while retaining NULL extraction config', async () => {
    const { service } = makeService();
    await (service as any).fetchCandidates(
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-02T00:00:00Z'),
    );
    const query = (service as any).analysisRepo.createQueryBuilder.mock.results[0].value;
    expect(
      query.andWhere.mock.calls.some(([sql]: [string]) =>
        String(sql).includes('contentExtractionConfig'),
      ),
    ).toBe(false);
  });

  it('uses the fixed weekly calendar window and Monday versus rolling Tuesday daily windows', () => {
    const { service } = makeService();
    expect((service as any).weeklyWindow('Europe/Berlin', 'weekly:2026-12-11')).toEqual({
      periodStart: new Date('2026-12-04T13:00:00.000Z'),
      periodEnd: new Date('2026-12-11T13:00:00.000Z'),
    });
    const monday = (service as any).dailyWindow('Europe/Berlin', 'daily:2026-12-14', 24);
    expect(monday.periodStart.toISOString()).toBe('2026-12-11T23:00:00.000Z');
    expect(monday.periodEnd.getTime()).toBeGreaterThan(monday.periodStart.getTime());
    const tuesday = (service as any).dailyWindow('Europe/Berlin', 'daily:2026-12-15', 24);
    expect(tuesday.periodEnd.getTime() - tuesday.periodStart.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it('keeps Monday coverage DST-aware from local Saturday midnight', () => {
    const { service } = makeService();
    const spring = (service as any).dailyWindow('Europe/Berlin', 'daily:2026-03-30', 24);
    const autumn = (service as any).dailyWindow('Europe/Berlin', 'daily:2026-11-02', 24);

    expect(spring.periodStart.toISOString()).toBe('2026-03-27T23:00:00.000Z');
    expect(autumn.periodStart.toISOString()).toBe('2026-10-30T23:00:00.000Z');
  });

  it('excludes legacy weekend scheduled facts from Monday no-duplicate exclusion and Weekly history', async () => {
    const { service, deliveryFactRepo, digestItemRepo, analysisRepo } = makeService();
    deliveryFactRepo.find.mockResolvedValue([
      { digestId: 'sat', periodKey: 'daily:2026-12-19', firstSucceededAt: new Date('2026-12-19') },
      { digestId: 'sun', periodKey: 'daily:2026-12-20', firstSucceededAt: new Date('2026-12-20') },
      {
        digestId: 'malformed',
        periodKey: 'daily:2026-02-30',
        firstSucceededAt: new Date('2026-12-20'),
      },
      { digestId: 'mon', periodKey: 'daily:2026-12-21', firstSucceededAt: new Date('2026-12-21') },
    ]);
    digestItemRepo.find.mockResolvedValue([
      { digestId: 'sat', articleId: 'sat-article', direction: DigestDirection.DISCOVER },
      { digestId: 'sun', articleId: 'sun-article', direction: DigestDirection.PROTECT },
      {
        digestId: 'malformed',
        articleId: 'malformed-article',
        direction: DigestDirection.DISCOVER,
      },
      { digestId: 'mon', articleId: 'mon-article', direction: DigestDirection.DISCOVER },
    ]);
    analysisRepo.find.mockResolvedValue(
      ['sat-article', 'sun-article', 'mon-article'].map((id) =>
        analysis(id, ContentClassification.DISCOVER, {
          article: {
            ...analysis(id).article,
            status: ArticleStatus.ANALYZED,
            deletedAt: null,
            source: { ...analysis(id).article.source, deletedAt: null },
          },
        }),
      ),
    );

    const history = await (service as any).fetchWeeklyHistory(
      'u',
      new Date('2026-12-18T13:00:00Z'),
      new Date('2026-12-25T13:00:00Z'),
      'Europe/Berlin',
    );

    expect(history.map((item: any) => item.analysis.articleId)).toEqual(['mon-article']);
  });

  it('keeps all delivered IDs in the Monday no-duplicate exclusion, including legacy weekend sends', async () => {
    const { service, deliveryFactRepo, digestItemRepo } = makeService();
    deliveryFactRepo.find.mockResolvedValue([
      { digestId: 'sat', periodKey: 'daily:2026-12-19' },
      { digestId: 'sun', periodKey: 'daily:2026-12-20' },
    ]);
    digestItemRepo.find.mockResolvedValue([
      { digestId: 'sat', articleId: 'sat-article' },
      { digestId: 'sun', articleId: 'sun-article' },
    ]);

    const ids = await (service as any).fetchDeliveredDailyArticleIds(
      'u',
      new Date('2026-12-19T00:00:00Z'),
      new Date('2026-12-21T10:00:00Z'),
    );

    expect(ids).toEqual(new Set(['sat-article', 'sun-article']));
  });

  it('starts a repeated scheduled Daily window at the previous coverage end, not delayed sentAt', async () => {
    const { service, digestRepo, analysisQueryBuilder } = makeService();
    digestRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      periodEnd: new Date('2026-12-15T00:00:00.000Z'),
      sentAt: new Date('2026-12-15T06:00:00.000Z'),
    });

    await service.buildForUser(
      { id: 'u', timezone: 'UTC' } as any,
      DigestType.DAILY,
      'daily:2026-12-16',
    );

    const rangeCall = analysisQueryBuilder.andWhere.mock.calls.find(
      ([sql]: [string]) =>
        sql === 'article.publishedAt >= :periodStart AND article.publishedAt < :periodEnd',
    );
    expect(rangeCall).toBeDefined();
    expect(rangeCall[1].periodStart.getTime()).toBeLessThan(rangeCall[1].periodEnd.getTime());
    expect(rangeCall[1].periodStart.getTime()).not.toBe(
      new Date('2026-12-17T00:00:00.000Z').getTime(),
    );
  });

  it('ignores a future previous coverage end for a backdated scheduled issue', async () => {
    const { service, digestRepo, analysisQueryBuilder } = makeService();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-16T12:00:00.000Z'));
    digestRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      periodEnd: new Date('2026-12-17T00:00:00.000Z'),
      sentAt: new Date('2026-12-17T06:00:00.000Z'),
    });

    try {
      await service.buildForUser(
        { id: 'u', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-12-16',
      );

      const rangeCall = analysisQueryBuilder.andWhere.mock.calls.find(
        ([sql]: [string]) =>
          sql === 'article.publishedAt >= :periodStart AND article.publishedAt < :periodEnd',
      );
      expect(rangeCall).toBeDefined();
      expect(rangeCall[1].periodStart.getTime()).toBeLessThan(rangeCall[1].periodEnd.getTime());
      expect(rangeCall[1].periodStart.getTime()).not.toBe(
        new Date('2026-12-17T00:00:00.000Z').getTime(),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps source preference in deterministic scoring direction before batch assembly', async () => {
    const { service } = makeService();
    const preferred = analysis('preferred', ContentClassification.BOTH, {
      affectedTechnology: 'Postgres',
      protectContent: { summary: 's', evidence: ['e'], actions: [] },
      article: {
        ...analysis('preferred').article,
        source: {
          role: 'specialist',
          preferredDirection: DigestDirection.PROTECT,
          eligibleDirections: ['discover', 'protect'],
        },
      },
    });
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'Postgres' },
    ]);
    const selected = await (service as any).selectDaily(
      [
        {
          candidate: { analysis: preferred },
          result: { eligible: true, score: 90, breakdown: {} },
        },
      ],
      3,
      'u',
    );
    expect(selected[0].direction).toBe(DigestDirection.PROTECT);
  });

  it('does not invoke a per-user AI classifier while selecting feed candidates', async () => {
    const { service, batch } = makeService();
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    await (service as any).selectDaily([], 3, 'u');
    expect(batch.assemblePersonalDigest).not.toHaveBeenCalled();
  });

  it('reserves candidate slots independently for Protect and Discover', () => {
    const { service } = makeService();
    const scored = Array.from({ length: 8 }, (_, i) => ({
      candidate: {
        analysis: analysis(
          `a${i}`,
          i % 2 ? ContentClassification.PROTECT : ContentClassification.DISCOVER,
          i % 2
            ? {
                affectedTechnology: 'Postgres',
                protectContent: { summary: 's', evidence: ['e'], actions: [] },
              }
            : {},
        ),
      },
      result: { eligible: true, score: 100 - i, breakdown: {} },
    }));
    const directions = new Map(
      scored.map((item, i) => [
        item.candidate.analysis.articleId,
        i % 2 ? DigestDirection.PROTECT : DigestDirection.DISCOVER,
      ]),
    );
    const selected = (service as any).selectWeekly(scored, directions, 3);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.some((item: any) => item.direction === DigestDirection.DISCOVER)).toBe(true);
    expect(selected.some((item: any) => item.direction === DigestDirection.PROTECT)).toBe(true);
  });

  it('does not put a Discover article in Protect when global classification has no Protect evidence', () => {
    const { service } = makeService();
    expect(
      (service as any).allowedDirections(analysis('discover', ContentClassification.DISCOVER), []),
    ).toEqual([DigestDirection.DISCOVER]);
  });

  it('rejects Discover for operational sources before permissive direction eligibility', () => {
    const { service } = makeService();
    const item = analysis('operational', ContentClassification.BOTH, {
      article: {
        ...analysis('operational').article,
        source: { role: 'operational', eligibleDirections: ['discover', 'protect'] },
      },
      affectedTechnology: 'Postgres',
      protectContent: { summary: 's', evidence: ['e'], actions: [] },
    });
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([
      DigestDirection.PROTECT,
    ]);
  });

  it('does not route Protect evidence to a different selected technology', () => {
    const { service } = makeService();
    const item = analysis('exact', ContentClassification.PROTECT, {
      affectedTechnology: 'Postgres',
      protectContent: { summary: 's', evidence: ['e'], actions: [] },
    });
    expect((service as any).allowedDirections(item, ['Redis'])).toEqual([]);
  });

  it('excludes routine non-breaking releases from both digest sections', () => {
    const { service } = makeService();
    const item = analysis('routine', ContentClassification.BOTH, {
      materialType: ArticleMaterialType.RELEASE_NOTES,
      releaseData: { version: '1.0.1' },
      affectedTechnology: 'Postgres',
      protectContent: null,
    });
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([]);
    expect((service as any).isCandidateQualityFit({ candidate: { analysis: item } }, false)).toBe(
      true,
    );
  });

  it('keeps a release with grounded migration evidence eligible for Protect', () => {
    const { service } = makeService();
    const item = analysis('migration', ContentClassification.PROTECT, {
      materialType: ArticleMaterialType.RELEASE_NOTES,
      releaseData: { breaking: true },
      affectedTechnology: 'Postgres',
      protectContent: { summary: 'migration', evidence: ['breaking migration'], actions: [] },
    });
    expect((service as any).allowedDirections(item, ['postgres'])).toEqual([
      DigestDirection.PROTECT,
    ]);
  });

  it('keeps paraphrased saved Protect evidence eligible for the exact selected technology', () => {
    const { service } = makeService();
    const item = analysis('paraphrase', ContentClassification.PROTECT, {
      affectedTechnology: 'Redis',
      protectContent: {
        summary: 'Redis fixes an authentication bypass.',
        evidence: ['The update closes a flaw that could let attackers bypass login checks.'],
        actions: ['Upgrade Redis.'],
      },
    });
    expect((service as any).allowedDirections(item, ['redis'])).toEqual([DigestDirection.PROTECT]);
  });

  it('skips an article whose global classification fits neither section', () => {
    const { service } = makeService();
    expect(
      (service as any).allowedDirections(analysis('rejected', ContentClassification.REJECTED), [
        'postgres',
      ]),
    ).toEqual([]);
  });

  it('keeps a materially stronger Protect item in the final batch result', async () => {
    const { service, batch } = makeService();
    const strong = {
      candidate: {
        analysis: analysis('strong', ContentClassification.PROTECT, {
          affectedTechnology: 'Postgres',
          protectContent: { summary: 's', evidence: ['e'], actions: [] },
        }),
      },
      result: { eligible: true, score: 100, breakdown: {} },
    };
    const candidate = {
      candidate: { analysis: analysis('candidate', ContentClassification.DISCOVER) },
      result: { eligible: true, score: 99, breakdown: {} },
    };
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'Postgres' },
    ]);
    const selected = await (service as any).selectDaily([strong, candidate], 1, 'u');
    expect(selected.map((item: any) => item.candidate.analysis.articleId)).toEqual([
      'candidate',
      'strong',
    ]);
    (service as any).assembleDigestBatch.mockRestore();
    batch.assemblePersonalDigest.mockResolvedValue({
      discoverArticleIds: [],
      protectArticleIds: ['strong'],
      intro: 'Protect.',
    });
    const finalResult = await (service as any).assembleDigestBatch(
      { id: 'u', timezone: 'UTC' },
      DigestType.DAILY,
      selected,
      1,
      new Date('2026-12-14T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
      new Map(),
    );
    expect(finalResult.items.map((item: any) => item.candidate.analysis.articleId)).toEqual([
      'strong',
    ]);
  });

  it('allocates a lower-ranked Protect fit before excess Discover items', () => {
    const { service } = makeService();
    const scored = [
      {
        candidate: { analysis: analysis('discover-1') },
        result: { eligible: true, score: 100, breakdown: {} },
      },
      {
        candidate: { analysis: analysis('discover-2') },
        result: { eligible: true, score: 99, breakdown: {} },
      },
      {
        candidate: {
          analysis: analysis('protect', ContentClassification.PROTECT, {
            affectedTechnology: 'Postgres',
            protectContent: { summary: 's', evidence: ['e'], actions: [] },
          }),
        },
        result: { eligible: true, score: 80, breakdown: {} },
      },
    ];
    const directions = new Map([
      ['discover-1', DigestDirection.DISCOVER],
      ['discover-2', DigestDirection.DISCOVER],
      ['protect', DigestDirection.PROTECT],
    ]);
    expect(
      (service as any).selectWeekly(scored, directions, 1).map((item: any) => item.direction),
    ).toEqual([DigestDirection.DISCOVER, DigestDirection.DISCOVER, DigestDirection.PROTECT]);
  });

  it('allows strong opinions as candidates but keeps quality and relevance thresholds', () => {
    const { service } = makeService();
    expect(
      (service as any).isCandidateQualityFit(
        {
          candidate: {
            analysis: analysis('strong-opinion', ContentClassification.DISCOVER, {
              materialType: ArticleMaterialType.OPINION,
              qualityScore: 90,
              relevanceScore: 90,
            }),
          },
        },
        false,
      ),
    ).toBe(true);
    expect(
      (service as any).isCandidateQualityFit(
        {
          candidate: {
            analysis: analysis('low-quality-opinion', ContentClassification.DISCOVER, {
              materialType: ArticleMaterialType.OPINION,
              qualityScore: 59,
              relevanceScore: 90,
            }),
          },
        },
        false,
      ),
    ).toBe(false);
    expect(
      (service as any).isCandidateQualityFit(
        {
          candidate: {
            analysis: analysis('low-relevance-opinion', ContentClassification.DISCOVER, {
              materialType: ArticleMaterialType.OPINION,
              qualityScore: 90,
              relevanceScore: 59,
            }),
          },
        },
        false,
      ),
    ).toBe(false);
  });

  it('accepts valid candidate scores hydrated as Postgres numeric strings', () => {
    const { service } = makeService();
    expect(
      (service as any).isCandidateQualityFit(
        {
          candidate: {
            analysis: analysis('numeric', ContentClassification.DISCOVER, {
              qualityScore: '72',
              relevanceScore: '60',
            }),
          },
        },
        false,
      ),
    ).toBe(true);
  });

  it('uses the fresh preferred section after a profile preference changes', async () => {
    const { service } = makeService();
    const item = analysis('both', ContentClassification.BOTH, {
      affectedTechnology: 'Postgres',
      protectContent: { summary: 's', evidence: ['e'], actions: [] },
      article: {
        ...analysis('both').article,
        source: {
          role: 'specialist',
          preferredDirection: DigestDirection.PROTECT,
          eligibleDirections: ['discover', 'protect'],
        },
      },
    });
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'Postgres' },
    ]);
    const scored = [
      { candidate: { analysis: item }, result: { eligible: true, score: 90, breakdown: {} } },
    ];
    const protectSelection = await (service as any).selectDaily(scored, 3, 'u');
    item.article.source.preferredDirection = DigestDirection.DISCOVER;
    const discoverSelection = await (service as any).selectDaily(scored, 3, 'u');
    expect(protectSelection[0].direction).toBe(DigestDirection.PROTECT);
    expect(discoverSelection[0].direction).toBe(DigestDirection.DISCOVER);
  });

  it('does not bypass candidate Daily=false for a Discover-selected both-fit article', () => {
    const { service } = makeService();
    const item = analysis('candidate', ContentClassification.BOTH, {
      shouldIncludeInDailyDigest: false,
      qualityScore: 90,
      relevanceScore: 90,
    });
    expect((service as any).isCandidateQualityFit({ candidate: { analysis: item } }, false)).toBe(
      true,
    );
  });

  it('persists digest-item direction and candidate provenance through buildForUser', async () => {
    const { service, digestItemRepo, analysisQueryBuilder, permanentActionService, batch } =
      makeService();
    const item = analysis('provenance');
    item.article.sourceId = 'source-provenance';
    item.article.source.name = 'Candidate source';
    analysisQueryBuilder.getMany.mockResolvedValue([item]);
    batch.assemblePersonalDigest.mockResolvedValue({
      discoverArticleIds: ['provenance'],
      protectArticleIds: [],
      intro: 'Discover.',
    });
    permanentActionService.findOrCreateBatch.mockResolvedValue(
      new Map([
        ['provenance', { useful: 'useful-id', not_useful: 'not-useful-id', save: 'save-id' }],
      ]),
    );
    (service as any).assembleDigestBatch.mockRestore();
    const result = await service.buildForUser(
      { id: 'u', timezone: 'UTC' } as any,
      DigestType.DAILY,
      'daily:2026-12-15',
    );
    expect(result.status).toBe(DigestStatus.DRAFT);
    expect(batch.assemblePersonalDigest.mock.calls[0][2][0]).toEqual(
      expect.objectContaining({ sourceId: 'source-provenance', sourceName: 'Candidate source' }),
    );
    expect(digestItemRepo.save).toHaveBeenCalledWith([
      expect.objectContaining({
        articleId: 'provenance',
        direction: DigestDirection.DISCOVER,
        isCandidate: false,
      }),
    ]);
  });

  it('retains revision and resend idempotence for the same user and period key', async () => {
    const { service, digestRepo } = makeService();
    digestRepo.findOne.mockResolvedValue({ id: 'sent', status: DigestStatus.SENT });
    await expect(
      service.buildForUser(
        { id: 'u', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-12-15',
      ),
    ).resolves.toEqual(expect.objectContaining({ id: 'sent' }));
    expect(digestRepo.save).not.toHaveBeenCalled();
  });
});
