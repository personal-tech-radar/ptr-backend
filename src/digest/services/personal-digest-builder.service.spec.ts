/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { DigestDirection } from '../entities/digest-item.entity';
import { DigestStatus, DigestType } from '../entities/digest.entity';
import { PersonalDigestBuilderService } from './personal-digest-builder.service';
import { SourceDirection, SourceRole } from '../../sources/entities/source.entity';

describe('PersonalDigestBuilderService', () => {
  const qb = {
    innerJoinAndSelect: jest.fn().mockReturnThis(),
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const digestRepo = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((value) => value),
    save: jest.fn((value) => Promise.resolve({ ...value, id: 'digest' })),
  };
  const metrics = { increment: jest.fn() };
  let service: PersonalDigestBuilderService;

  beforeEach(() => {
    jest.clearAllMocks();
    qb.getMany.mockResolvedValue([]);
    digestRepo.findOne.mockResolvedValue(null);
    service = new PersonalDigestBuilderService(
      {
        createQueryBuilder: jest.fn(() => qb),
        count: jest.fn().mockResolvedValue(0),
        find: jest.fn().mockResolvedValue([]),
      } as any,
      { count: jest.fn().mockResolvedValue(0), find: jest.fn().mockResolvedValue([]) } as any,
      { count: jest.fn().mockResolvedValue(0) } as any,
      { count: jest.fn().mockResolvedValue(0), find: jest.fn().mockResolvedValue([]) } as any,
      { count: jest.fn().mockResolvedValue(0), find: jest.fn().mockResolvedValue([]) } as any,
      {
        count: jest.fn().mockResolvedValue(0),
        createQueryBuilder: jest.fn(() => ({
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getRawOne: jest.fn().mockResolvedValue({ sources: '0', publications: '0' }),
        })),
      } as any,
      digestRepo as any,
      { create: jest.fn(), save: jest.fn(), find: jest.fn().mockResolvedValue([]) } as any,
      { buildProfile: jest.fn() } as any,
      {
        computeScore: jest.fn((candidate: any, _profile: any, direction: DigestDirection) => ({
          eligible: true,
          score: Number(candidate.analysis.qualityScore ?? candidate.analysis.relevanceScore ?? 100),
          breakdown: { direction },
        })),
      } as any,
      { findOrCreateLinksBatch: jest.fn() } as any,
      { findOrCreate: jest.fn() } as any,
      { generateIntro: jest.fn() } as any,
      { renderHtml: jest.fn(), renderText: jest.fn() } as any,
      metrics as any,
      { findSelectedByUser: jest.fn().mockResolvedValue([]) } as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
    );
  });

  it('persists skipped_empty and does not render email when the period has no candidates', async () => {
    const digest = await service.buildForUser(
      { id: 'user', timezone: 'Europe/Berlin' } as any,
      DigestType.DAILY,
      'daily:2026-07-31',
    );
    expect(digest.status).toBe(DigestStatus.SKIPPED_EMPTY);
    expect(digest.periodKey).toBe('daily:2026-07-31');
    expect(metrics.increment).toHaveBeenCalledWith('digests_total', {
      outcome: 'skipped_empty',
      type: DigestType.DAILY,
    });
  });

  it('renders an empty administrator preview with the requested local date', async () => {
    const digest = await service.buildForUser(
      { id: 'user', timezone: 'Asia/Tbilisi' } as any,
      DigestType.DAILY,
      'admin-replay:admin:daily:2026-12-07',
      {
        mode: 'admin_preview' as any,
        actualRecipientEmail: 'admin@example.com',
        windowOverride: {
          periodStart: new Date('2026-12-06T20:00:00.000Z'),
          periodEnd: new Date('2026-12-07T20:00:00.000Z'),
        },
        subjectDate: '2026-12-07',
      },
    );
    expect(digest.status).toBe(DigestStatus.DRAFT);
    expect(digest.subject).toContain('Daily Digest / 2026.12.07');
    expect(digest.intro).toContain('Administrator preview');
    expect((service as any).emailTemplateService.renderHtml).toHaveBeenCalled();
  });

  it('returns the existing digest for the same user, type, and local period', async () => {
    const existing = { id: 'existing', status: DigestStatus.DRAFT };
    digestRepo.findOne.mockResolvedValueOnce(existing);
    await expect(
      service.buildForUser(
        { id: 'user', timezone: 'UTC' } as any,
        DigestType.WEEKLY,
        'weekly:2026-07-31',
      ),
    ).resolves.toBe(existing);
    expect(digestRepo.save).not.toHaveBeenCalled();
  });

  it('keeps the earliest Daily direction when preview history repeats an article', async () => {
    const itemRepo = (service as any).digestItemRepo;
    itemRepo.find.mockResolvedValue([
      { digestId: 'fri', articleId: 'article-1', position: 1, direction: DigestDirection.PROTECT },
      { digestId: 'mon', articleId: 'article-1', position: 1, direction: DigestDirection.DISCOVER },
    ]);
    (service as any).analysisRepo.find.mockResolvedValue([
      { articleId: 'article-1', article: { source: {} } },
    ]);

    await expect((service as any).fetchPreviewHistory(['mon', 'fri'])).resolves.toEqual([
      {
        analysis: { articleId: 'article-1', article: { source: {} } },
        direction: DigestDirection.DISCOVER,
      },
    ]);
  });

  it('keeps NULL extraction-config articles while excluding short metadata-only content', async () => {
    await (service as any).fetchCandidates(
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-02T00:00:00Z'),
    );

    expect(
      qb.andWhere.mock.calls.some(([sql]: [string]) =>
        sql.includes(
          `NOT ((COALESCE(article."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(article."rawContent"), 0) < 240)`,
        ),
      ),
    ).toBe(true);
  });

  it('reserves candidate slots after fit and lets Discover use remaining capacity', async () => {
    const ai = (service as any).aiDigestService;
    ai.classifyDirection = jest.fn();
    ai.classifyDirection
      .mockResolvedValueOnce(DigestDirection.DISCOVER)
      .mockResolvedValueOnce(DigestDirection.DISCOVER)
      .mockResolvedValueOnce(DigestDirection.DISCOVER)
      .mockResolvedValueOnce(DigestDirection.DISCOVER)
      .mockResolvedValueOnce(DigestDirection.PROTECT)
      .mockResolvedValueOnce(DigestDirection.PROTECT)
      .mockResolvedValueOnce(DigestDirection.PROTECT);
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate' },
    ]);

    const scored = Array.from({ length: 6 }, (_, index) => ({
      candidate: {
        analysis: {
          articleId: `article-${index}`,
          article: { sourceId: index === 0 ? 'candidate-source' : 'source' },
        },
      },
      result: {
        eligible: true,
        score: index === 0 ? 95 : 101 - index,
        breakdown: {},
      },
    }));

    const scoreByArticle = new Map(
      scored.map((item) => [item.candidate.analysis.articleId, item.result.score]),
    );
    (service as any).relevanceScoringService.computeScore.mockImplementation((candidate: any, _profile: any, direction: DigestDirection) => ({
      eligible: true,
      score: scoreByArticle.get(candidate.analysis.articleId),
      breakdown: { direction },
    }));
    const selected = await (service as any).selectDaily(scored, 3, 'user');

    expect(selected).toHaveLength(5);
    expect(
      selected.filter((item: any) => item.direction === DigestDirection.DISCOVER),
    ).toHaveLength(3);
    expect(selected.filter((item: any) => item.direction === DigestDirection.PROTECT)).toHaveLength(
      2,
    );
    expect(
      selected.some((item: any) => item.candidate.analysis.article.sourceId === 'candidate-source'),
    ).toBe(true);
    expect(selected.some((item: any) => item.isCandidate)).toBe(true);
    expect(selected[0].isCandidate).toBe(false);
  });

  it('reserves candidate slots independently for Protect and Discover', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest
      .fn()
      .mockImplementation((analysis: any) =>
        Promise.resolve(
          analysis.article.sourceId === 'protect-source'
            ? DigestDirection.PROTECT
            : analysis.article.sourceId === 'release-source'
              ? DigestDirection.DISCOVER
              : DigestDirection.DISCOVER,
        ),
      );
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'protect-source', status: 'verified' },
      { activatedSourceId: 'discover-source', status: 'verified' },
      { activatedSourceId: 'release-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'protect-source', maturity: 'candidate', status: 'candidate', enabled: true },
      { id: 'discover-source', maturity: 'candidate', status: 'candidate', enabled: true },
      { id: 'release-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);

    const scored = [
      ...Array.from({ length: 2 }, (_, index) => ({
        candidate: {
          analysis: {
            articleId: `protect-${index}`,
            article: { sourceId: 'protect-source' },
            qualityScore: 85,
            relevanceScore: 80,
            materialType: 'article',
            shouldIncludeInDailyDigest: true,
          },
        },
        result: { eligible: true, score: 110 - index, breakdown: {} },
      })),
      ...Array.from({ length: 2 }, (_, index) => ({
        candidate: {
          analysis: {
            articleId: `discover-${index}`,
            article: { sourceId: 'discover-source' },
            qualityScore: 85,
            relevanceScore: 80,
            materialType: 'article',
            shouldIncludeInDailyDigest: true,
          },
        },
        result: { eligible: true, score: 100 - index, breakdown: {} },
      })),
      {
        candidate: {
          analysis: {
            articleId: 'release-only',
            article: { sourceId: 'release-source' },
            materialType: 'release_notes',
            releaseData: { version: '1.2.3' },
            qualityScore: 85,
            relevanceScore: 80,
            shouldIncludeInDailyDigest: true,
          },
        },
        result: { eligible: true, score: 99, breakdown: {} },
      },
    ];

    const selected = await (service as any).selectDaily(scored, 3, 'user');

    expect(selected.filter((item: any) => item.direction === DigestDirection.PROTECT)).toHaveLength(
      2,
    );
    expect(
      selected.filter((item: any) => item.direction === DigestDirection.DISCOVER),
    ).toHaveLength(2);
    expect(selected.some((item: any) => item.candidate.analysis.articleId === 'release-only')).toBe(
      false,
    );
  });

  it('does not put a testing article in Protect when the classifier finds no Protect evidence', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: true,
      protectFit: false,
      preferredDirection: DigestDirection.DISCOVER,
    });
    const selected = await (service as any).selectDaily(
      [
        {
          candidate: { analysis: { articleId: 'test', article: { sourceId: 'source' } } },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );
    expect(selected[0].direction).toBe(DigestDirection.DISCOVER);
  });

  it('rejects Discover for operational sources before applying permissive direction eligibility', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: true,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: DigestDirection.DISCOVER,
    });

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'operational-discover',
              article: {
                sourceId: 'operational-source',
                source: {
                  role: SourceRole.OPERATIONAL,
                  eligibleDirections: [SourceDirection.DISCOVER, SourceDirection.PROTECT],
                },
              },
            },
          },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );

    expect(selected).toEqual([]);
  });

  it('does not route Protect evidence to a different selected technology', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'React' },
    ]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: false,
      protectFit: true,
      protectEvidence: [{ type: 'security', excerpt: 'Angular vulnerability requires a patch' }],
      preferredDirection: DigestDirection.PROTECT,
    });

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'angular-article',
              affectedTechnology: 'Angular',
              article: { sourceId: 'source' },
            },
          },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );

    expect(selected).toEqual([]);
  });

  it('excludes routine non-breaking releases from both digest sections', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn();

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'routine-release',
              materialType: 'release_notes',
              releaseData: { version: '1.2.3' },
              breakingChanges: false,
              urgencyScore: 20,
              securityData: null,
              article: { sourceId: 'source' },
            },
          },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );

    expect(selected).toEqual([]);
    expect((service as any).aiDigestService.classifyDirection).toHaveBeenCalledTimes(1);
  });

  it('keeps a release with grounded migration evidence eligible for Protect', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([
      { kind: 'technology', name: 'React' },
    ]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: false,
      protectFit: true,
      protectEvidence: [
        { type: 'maintenance', excerpt: 'migration requires a compatibility review' },
      ],
      preferredDirection: DigestDirection.PROTECT,
    });

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'maintenance-release',
              affectedTechnology: 'React',
              materialType: 'release_notes',
              releaseData: { version: '2.0.0' },
              breakingChanges: false,
              securityData: null,
              protectContent: {
                summary: 'The migration requires a compatibility review.',
                evidence: ['migration requires a compatibility review'],
                actions: ['Review compatibility before upgrading'],
              },
              article: { sourceId: 'source' },
            },
          },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );

    expect(selected).toHaveLength(1);
    expect(selected[0].direction).toBe(DigestDirection.PROTECT);
  });

  it('skips an article whose fresh classification fits neither section', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
    await expect(
      (service as any).selectDaily(
        [
          {
            candidate: { analysis: { articleId: 'generic', article: { sourceId: 'source' } } },
            result: { score: 99 },
          },
        ],
        3,
        'user',
      ),
    ).resolves.toEqual([]);
  });

  it('lets a similarly ranked candidate enter without displacing a materially stronger Protect item', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest
      .fn()
      .mockResolvedValue(DigestDirection.PROTECT);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    const scored = [100, 99, 98, 97, 96, 95].map((score, index) => ({
      candidate: {
        analysis: {
          articleId: `strong-${index}`,
          article: { sourceId: index === 5 ? 'candidate-source' : 'source' },
        },
      },
      result: { eligible: true, score, breakdown: {} },
    }));
    const selected = await (service as any).selectDaily(scored, 3, 'user');
    expect(selected).toHaveLength(3);
    expect(selected[0].result.score).toBe(100);
    expect(selected.some((item: any) => item.isCandidate)).toBe(true);
  });

  it('allocates a lower-ranked Protect fit before six higher-ranked Discover items', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest
      .fn()
      .mockImplementation((analysis: any) =>
        Promise.resolve(
          analysis.article.sourceId === 'candidate-source'
            ? DigestDirection.PROTECT
            : DigestDirection.DISCOVER,
        ),
      );
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    const ordinary = [100, 99, 98, 97, 96, 95].map((score, index) => ({
      candidate: {
        analysis: { articleId: `discover-${index}`, article: { sourceId: 'source' } },
      },
      result: { eligible: true, score, breakdown: {} },
    }));
    const candidate = {
      candidate: {
        analysis: { articleId: 'protect-candidate', article: { sourceId: 'candidate-source' } },
      },
      result: { eligible: true, score: 94, breakdown: {} },
    };
    const selected = await (service as any).selectDaily([...ordinary, candidate], 3, 'user');
    expect(selected).toHaveLength(4);
    expect(
      selected.filter((item: any) => item.direction === DigestDirection.DISCOVER),
    ).toHaveLength(3);
    expect(selected.filter((item: any) => item.direction === DigestDirection.PROTECT)).toHaveLength(
      1,
    );
    expect(selected.some((item: any) => item.isCandidate)).toBe(true);
    expect(selected.some((item: any) => item.result.score === 100)).toBe(true);
  });

  it('does not reserve a candidate opinion with insufficient quality despite a classification fit', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest
      .fn()
      .mockResolvedValue(DigestDirection.DISCOVER);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'sain',
              article: { sourceId: 'candidate-source' },
              materialType: 'opinion',
              qualityScore: 70,
              relevanceScore: 75,
              shouldIncludeInDailyDigest: true,
            },
          },
          result: { eligible: true, score: 95, breakdown: {} },
        },
      ],
      3,
      'user',
    );
    expect(selected).toEqual([]);
  });

  it.each([
    ['Dokploy reliability release', 'keep replica set containers running'],
    ['Strapi boot repair', 'A dynamic zone that lists a missing component now stops boot'],
  ])(
    'classifies and admits a candidate %s with grounded Protect evidence',
    async (title, excerpt) => {
      (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
      (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
        discoverFit: false,
        protectFit: true,
        protectEvidence: [{ type: 'reliability', excerpt }],
        preferredDirection: DigestDirection.PROTECT,
      });
      (service as any).candidateRepo.find.mockResolvedValue([
        { activatedSourceId: 'candidate-source', status: 'verified' },
      ]);
      (service as any).sourceRepo.find.mockResolvedValue([
        { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
      ]);

      const selected = await (service as any).selectDaily(
        [
          {
            candidate: {
              analysis: {
                articleId: title,
                materialType: 'release_notes',
                releaseData: { version: '0.31.11' },
                protectContent: {
                  summary: 'Keeps replica set containers running.',
                  evidence: [excerpt],
                  actions: ['Upgrade to the fixed release.'],
                },
                shouldIncludeInDailyDigest: false,
                qualityScore: 85,
                relevanceScore: 85,
                article: { sourceId: 'candidate-source', title },
              },
            },
            result: { eligible: true, score: 90, breakdown: {} },
          },
        ],
        3,
        'user',
      );

      expect((service as any).aiDigestService.classifyDirection).toHaveBeenCalledTimes(1);
      expect(selected).toHaveLength(1);
      expect(selected[0].direction).toBe(DigestDirection.PROTECT);
    },
  );

  it('keeps a cosmetic release out of Daily and Discover without grounded Protect evidence', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: true,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: DigestDirection.DISCOVER,
    });
    (service as any).candidateRepo.find.mockResolvedValue([]);
    (service as any).sourceRepo.find.mockResolvedValue([]);

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'cosmetic-release',
              materialType: 'release_notes',
              releaseData: { version: '1.2.3' },
              shouldIncludeInDailyDigest: false,
              article: { sourceId: 'source', title: 'UI and documentation updates' },
            },
          },
          result: { eligible: true, score: 90, breakdown: {} },
        },
      ],
      3,
      'user',
    );

    expect((service as any).aiDigestService.classifyDirection).toHaveBeenCalledTimes(1);
    expect(selected).toEqual([]);
  });

  it('requires persisted release Protect evidence without excluding non-release Protect editorial', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: false,
      protectFit: true,
      protectEvidence: [{ type: 'security', excerpt: 'CVE-2026-4000' }],
      preferredDirection: DigestDirection.PROTECT,
    });
    (service as any).candidateRepo.find.mockResolvedValue([]);
    (service as any).sourceRepo.find.mockResolvedValue([]);
    const makeItem = (articleId: string, analysis: Record<string, unknown>) => ({
      candidate: {
        analysis: {
          articleId,
          qualityScore: 90,
          relevanceScore: 90,
          article: { sourceId: 'source', title: articleId },
          ...analysis,
        },
      },
      result: { eligible: true, score: 90, breakdown: {} },
    });

    const selected = await (service as any).selectDaily(
      [
        makeItem('redis-8.12.2', {
          materialType: 'release_notes',
          releaseData: { version: '8.12.2' },
          protectContent: {
            summary: 'Security fixes.',
            evidence: ['CVE-2026-4000'],
            actions: ['Upgrade Redis.'],
          },
        }),
        makeItem('dokploy-0.31.11', {
          materialType: 'release_notes',
          releaseData: { version: '0.31.11' },
          protectContent: null,
        }),
        makeItem('incident-editorial', {
          materialType: 'article',
          protectContent: null,
        }),
      ],
      3,
      'user',
    );

    expect(selected.map((item: any) => item.candidate.analysis.articleId)).toEqual([
      'redis-8.12.2',
      'incident-editorial',
    ]);
    expect(selected.every((item: any) => item.direction === DigestDirection.PROTECT)).toBe(true);
  });

  it('accepts valid candidate scores hydrated as Postgres numeric strings', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest
      .fn()
      .mockResolvedValue(DigestDirection.DISCOVER);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'candidate-with-string-scores',
              article: { sourceId: 'candidate-source' },
              materialType: 'article',
              qualityScore: '85',
              relevanceScore: '85',
              shouldIncludeInDailyDigest: true,
            },
          },
          result: { eligible: true, score: 95, breakdown: {} },
        },
      ],
      3,
      'user',
    );
    expect(selected).toHaveLength(1);
    expect(selected[0].isCandidate).toBe(true);
  });

  it('uses the fresh preferred section for a both-fit article and changes stale cache when fit changes', async () => {
    (service as any).directionRepo = {
      findOne: jest.fn().mockResolvedValue({
        userId: 'user',
        articleId: 'article',
        direction: DigestDirection.PROTECT,
      }),
      save: jest.fn(),
    };
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: true,
      protectFit: true,
      preferredDirection: DigestDirection.DISCOVER,
    });
    const bothFit = await (service as any).selectDaily(
      [
        {
          candidate: { analysis: { articleId: 'article', article: { sourceId: 'source' } } },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );
    expect(bothFit[0].direction).toBe(DigestDirection.DISCOVER);

    (service as any).directionRepo.findOne.mockResolvedValue({
      userId: 'user',
      articleId: 'article',
      direction: DigestDirection.PROTECT,
    });
    (service as any).aiDigestService.classifyDirection.mockResolvedValue({
      discoverFit: true,
      protectFit: false,
      preferredDirection: DigestDirection.DISCOVER,
    });
    const reclassified = await (service as any).selectDaily(
      [
        {
          candidate: { analysis: { articleId: 'article', article: { sourceId: 'source' } } },
          result: { score: 99 },
        },
      ],
      3,
      'user',
    );
    expect(reclassified[0].direction).toBe(DigestDirection.DISCOVER);
    expect((service as any).directionRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ direction: DigestDirection.DISCOVER }),
    );
  });

  it('does not bypass candidate Daily=false for a Discover-selected both-fit article', async () => {
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);
    (service as any).aiDigestService.classifyDirection = jest.fn().mockResolvedValue({
      discoverFit: true,
      protectFit: true,
      protectEvidence: [{ type: 'reliability', excerpt: 'keep replica set containers running' }],
      preferredDirection: DigestDirection.DISCOVER,
    });

    const selected = await (service as any).selectDaily(
      [
        {
          candidate: {
            analysis: {
              articleId: 'discover-both-fit',
              article: { sourceId: 'candidate-source' },
              shouldIncludeInDailyDigest: false,
              qualityScore: 85,
              relevanceScore: 85,
              materialType: 'article',
            },
          },
          result: { eligible: true, score: 90, breakdown: {} },
        },
      ],
      3,
      'user',
    );

    expect(selected).toEqual([]);
  });

  it('persists the daily Candidate snapshot on each digest item', async () => {
    const analysis = {
      articleId: 'article-1',
      article: {
        id: 'article-1',
        sourceId: 'candidate-source',
        title: 'Article',
        url: 'https://example.com',
      },
      shortSummary: 'Summary',
    };
    qb.getMany.mockResolvedValue([analysis]);
    (service as any).userScoringProfileService.buildProfile.mockResolvedValue({});
    (service as any).relevanceScoringService.computeScore.mockReturnValue({
      eligible: true,
      score: 100,
      breakdown: {},
    });
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate' },
    ]);
    (service as any).aiDigestService.classifyDirection = jest.fn();
    (service as any).aiDigestService.classifyDirection.mockResolvedValue(DigestDirection.DISCOVER);
    (service as any).aiDigestService.generateIntro.mockResolvedValue('Intro');
    (service as any).personalArticleLinkService.findOrCreateLinksBatch = jest.fn();
    (service as any).personalArticleLinkService.findOrCreateLinksBatch.mockResolvedValue(
      new Map([['article-1', 'link-1']]),
    );
    (service as any).permanentActionService.findOrCreateBatch = jest.fn();
    (service as any).permanentActionService.buildUrl = jest.fn();
    (service as any).permanentActionService.findOrCreateBatch.mockResolvedValue(
      new Map([['article-1', {}]]),
    );
    (service as any).permanentActionService.buildUrl.mockReturnValue('https://example.com/action');
    (service as any).emailTemplateService.renderHtml.mockReturnValue('<p>html</p>');
    (service as any).emailTemplateService.renderText.mockReturnValue('text');
    const digestItemRepo = (service as any).digestItemRepo;
    digestItemRepo.create.mockImplementation((value: unknown) => value);
    digestItemRepo.save.mockResolvedValue([]);

    await service.buildForUser(
      { id: 'user', timezone: 'UTC' } as any,
      DigestType.DAILY,
      'daily:2026-07-31',
    );

    expect(digestItemRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ isCandidate: true }),
    );
  });

  it('uses the configured portal origin for the View all link in generated emails', async () => {
    const previousAppUrl = process.env.APP_URL;
    const previousFrontAppUrl = process.env.FRONT_APP_URL;
    process.env.APP_URL = 'http://localhost:3300';
    process.env.FRONT_APP_URL = 'http://localhost:4300/';

    try {
      const analysis = {
        articleId: 'article-1',
        article: {
          id: 'article-1',
          sourceId: 'source-1',
          title: 'Article',
          url: 'https://example.com/article',
          source: { name: 'Example' },
        },
        shortSummary: 'Summary',
      };
      qb.getMany.mockResolvedValue([analysis]);
      (service as any).userScoringProfileService.buildProfile.mockResolvedValue({});
      (service as any).relevanceScoringService.computeScore.mockReturnValue({
        eligible: true,
        score: 100,
        breakdown: {},
      });
      (service as any).aiDigestService.classifyDirection = jest
        .fn()
        .mockResolvedValue(DigestDirection.DISCOVER);
      (service as any).aiDigestService.generateIntro.mockResolvedValue(
        'Digest context appears first. A second sentence is not part of the subject.',
      );
      (service as any).personalArticleLinkService.findOrCreateLinksBatch.mockResolvedValue(
        new Map([['article-1', 'link-1']]),
      );
      (service as any).permanentActionService.findOrCreateBatch = jest
        .fn()
        .mockResolvedValue(new Map([['article-1', {}]]));
      (service as any).permanentActionService.buildUrl = jest
        .fn()
        .mockReturnValue('https://example.com/action');
      (service as any).emailTemplateService.renderHtml.mockReturnValue('<p>html</p>');
      (service as any).emailTemplateService.renderText.mockReturnValue('text');
      (service as any).digestItemRepo.create.mockImplementation((value: unknown) => value);
      (service as any).digestItemRepo.save.mockResolvedValue([]);

      await service.buildForUser(
        { id: 'user', timezone: 'UTC' } as any,
        DigestType.DAILY,
        'daily:2026-07-31',
      );

      expect((service as any).emailTemplateService.renderHtml).toHaveBeenNthCalledWith(
        1,
        expect.stringMatching(
          /^Daily Digest \/ \d{4}\.\d{2}\.\d{2} Digest context appears first\.$/,
        ),
        'Digest context appears first. A second sentence is not part of the subject.',
        expect.any(Array),
        expect.any(Object),
        'http://localhost:4300/radar',
      );
      expect((service as any).emailTemplateService.renderText).toHaveBeenNthCalledWith(
        1,
        expect.stringMatching(
          /^Daily Digest \/ \d{4}\.\d{2}\.\d{2} Digest context appears first\.$/,
        ),
        'Digest context appears first. A second sentence is not part of the subject.',
        expect.any(Array),
        expect.any(Object),
        'http://localhost:4300/radar',
      );
      expect((service as any).emailTemplateService.renderHtml.mock.calls.flat()).not.toContain(
        'http://localhost:3300/radar',
      );
      const subject = (service as any).emailTemplateService.renderHtml.mock.calls[0][0] as string;
      expect(subject).toContain(' Digest context appears first.');
      expect(subject).not.toContain('A second sentence');
    } finally {
      if (previousAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = previousAppUrl;
      if (previousFrontAppUrl === undefined) delete process.env.FRONT_APP_URL;
      else process.env.FRONT_APP_URL = previousFrontAppUrl;
    }
  });

  it('uses the fixed Friday 14:00 local half-open weekly window', () => {
    const window = (service as any).weeklyWindow('Europe/Berlin', 'weekly:2026-07-31');

    expect(window.periodStart.toISOString()).toBe('2026-07-24T12:00:00.000Z');
    expect(window.periodEnd.toISOString()).toBe('2026-07-31T12:00:00.000Z');
  });

  it('reserves only ingestible verified candidates and excludes promoted, degraded, or disabled sources', async () => {
    const ai = (service as any).aiDigestService;
    ai.classifyDirection = jest
      .fn()
      .mockImplementation((analysis: any) =>
        Promise.resolve(
          analysis.article.sourceId === 'candidate-source'
            ? DigestDirection.DISCOVER
            : DigestDirection.PROTECT,
        ),
      );
    (service as any).technologyInterestQueryService.findSelectedByUser.mockResolvedValue([]);
    const scored = [
      {
        candidate: {
          analysis: { articleId: 'candidate-article', article: { sourceId: 'candidate-source' } },
        },
        result: { eligible: true, score: 95, breakdown: {} },
      },
      {
        candidate: {
          analysis: { articleId: 'active-article', article: { sourceId: 'active-source' } },
        },
        result: { eligible: true, score: 99, breakdown: {} },
      },
      {
        candidate: {
          analysis: { articleId: 'degraded-article', article: { sourceId: 'degraded-source' } },
        },
        result: { eligible: true, score: 98, breakdown: {} },
      },
      {
        candidate: {
          analysis: { articleId: 'disabled-article', article: { sourceId: 'disabled-source' } },
        },
        result: { eligible: true, score: 97, breakdown: {} },
      },
    ];
    (service as any).candidateRepo.find.mockResolvedValue([
      { activatedSourceId: 'candidate-source', status: 'verified' },
      { activatedSourceId: 'active-source', status: 'active' },
      { activatedSourceId: 'degraded-source', status: 'verified' },
      { activatedSourceId: 'disabled-source', status: 'verified' },
    ]);
    (service as any).sourceRepo.find.mockResolvedValue([
      { id: 'candidate-source', maturity: 'candidate', status: 'candidate', enabled: true },
    ]);

    const selected = await (service as any).selectDaily(scored, 3, 'user');

    expect(selected[0].isCandidate).toBe(true);
    expect(selected[1].isCandidate).toBe(false);
    expect(selected[2].isCandidate).toBe(false);
    expect(selected[3].isCandidate).toBe(false);
  });

  it('starts Monday Daily at Saturday local midnight and deduplicates delivered weekend articles', async () => {
    const window = (service as any).dailyWindow('America/New_York', 'daily:2026-11-02', 24);

    expect(window.periodStart.toISOString()).toBe('2026-10-31T04:00:00.000Z');
    expect(window.periodEnd).toBeInstanceOf(Date);

    (service as any).deliveryFactRepo.find.mockResolvedValue([
      { digestId: 'saturday-digest' },
      { digestId: 'sunday-digest' },
    ]);
    (service as any).digestItemRepo.find.mockResolvedValue([
      { articleId: 'already-delivered' },
      { articleId: 'already-delivered' },
      { articleId: 'keep' },
    ]);

    await expect(
      (service as any).fetchDeliveredDailyArticleIds(
        'user',
        new Date('2026-10-31T04:00:00.000Z'),
        new Date('2026-11-02T14:00:00.000Z'),
      ),
    ).resolves.toEqual(new Set(['already-delivered', 'keep']));
  });

  it('builds Monday Daily from Saturday and removes articles delivered on the weekend', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-02T14:00:00.000Z'));
    try {
      const delivered = {
        articleId: 'delivered-weekend',
        article: { sourceId: 'source-1' },
      };
      const fresh = { articleId: 'fresh-monday', article: { sourceId: 'source-1' } };
      const fetchCandidates = jest
        .spyOn(service as any, 'fetchCandidates')
        .mockResolvedValue([delivered, fresh]);
      jest
        .spyOn(service as any, 'scoreForUser')
        .mockImplementation(async (_userId: string, analyses: any[]) =>
          analyses.map((analysis) => ({
            candidate: { analysis },
            result: { eligible: true, score: 100, breakdown: {} },
          })),
        );
      const selectDaily = jest.spyOn(service as any, 'selectDaily').mockResolvedValue([]);
      (service as any).deliveryFactRepo.find.mockResolvedValue([{ digestId: 'sunday-digest' }]);
      (service as any).digestItemRepo.find.mockResolvedValue([{ articleId: 'delivered-weekend' }]);

      await expect(
        service.buildForUser(
          { id: 'user', timezone: 'America/New_York' } as any,
          DigestType.DAILY,
          'daily:2026-11-02',
        ),
      ).resolves.toEqual(expect.objectContaining({ status: DigestStatus.SKIPPED_EMPTY }));

      expect(fetchCandidates).toHaveBeenCalledWith(
        new Date('2026-10-31T04:00:00.000Z'),
        new Date('2026-11-02T14:00:00.000Z'),
      );
      expect(
        selectDaily.mock.calls[0][0].map((item: any) => item.candidate.analysis.articleId),
      ).toEqual(['fresh-monday']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps Tuesday Daily on the regular rolling 24-hour window', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-03T14:00:00.000Z'));
    try {
      const fetchCandidates = jest.spyOn(service as any, 'fetchCandidates').mockResolvedValue([]);
      jest.spyOn(service as any, 'scoreForUser').mockResolvedValue([]);
      jest.spyOn(service as any, 'selectDaily').mockResolvedValue([]);

      await service.buildForUser(
        { id: 'user', timezone: 'America/New_York' } as any,
        DigestType.DAILY,
        'daily:2026-11-03',
      );

      expect(fetchCandidates).toHaveBeenCalledWith(
        new Date('2026-11-02T14:00:00.000Z'),
        new Date('2026-11-03T14:00:00.000Z'),
      );
      expect((service as any).deliveryFactRepo.find).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('deduplicates stored daily articles and caps each retained direction at six', () => {
    const scored = Array.from({ length: 14 }, (_, index) => ({
      candidate: { analysis: { articleId: index < 2 ? 'duplicate' : `article-${index}` } },
      result: { eligible: true, score: 100 - index, breakdown: {} },
    }));
    const directions = new Map(
      scored.map((item, index) => [
        item.candidate.analysis.articleId,
        index % 2 === 0 ? DigestDirection.DISCOVER : DigestDirection.PROTECT,
      ]),
    );

    const selected = (service as any).selectWeekly(scored, directions, 6);

    expect(selected).toHaveLength(12);
    expect(new Set(selected.map((item: any) => item.candidate.analysis.articleId)).size).toBe(12);
    expect(
      selected.filter((item: any) => item.direction === DigestDirection.DISCOVER),
    ).toHaveLength(6);
    expect(selected.filter((item: any) => item.direction === DigestDirection.PROTECT)).toHaveLength(
      6,
    );
  });

  it('uses the earliest successful Daily direction when facts contain a duplicate article', async () => {
    const deliveryFactRepo = (service as any).deliveryFactRepo;
    deliveryFactRepo.find.mockResolvedValue([
      {
        digestId: 'later-digest',
        firstSucceededAt: new Date('2026-07-30T10:00:00Z'),
        id: 'fact-later',
      },
      {
        digestId: 'earlier-digest',
        firstSucceededAt: new Date('2026-07-29T10:00:00Z'),
        id: 'fact-earlier',
      },
    ]);
    (service as any).digestItemRepo.find.mockResolvedValue([
      { digestId: 'later-digest', articleId: 'article-1', direction: DigestDirection.PROTECT },
      { digestId: 'earlier-digest', articleId: 'article-1', direction: DigestDirection.DISCOVER },
    ]);
    (service as any).analysisRepo.find.mockResolvedValue([
      { articleId: 'article-1', article: { sourceId: 'source-1' } },
    ]);

    const history = await (service as any).fetchWeeklyHistory(
      'user',
      new Date('2026-07-28T00:00:00Z'),
      new Date('2026-08-01T00:00:00Z'),
    );

    expect(deliveryFactRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ order: { firstSucceededAt: 'ASC', id: 'ASC' } }),
    );
    expect(history).toEqual([
      expect.objectContaining({
        analysis: expect.objectContaining({ articleId: 'article-1' }),
        direction: DigestDirection.DISCOVER,
      }),
    ]);
  });
});
