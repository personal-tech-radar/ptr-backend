/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { DigestDirection } from '../entities/digest-item.entity';
import { DigestStatus, DigestType } from '../entities/digest.entity';
import { PersonalDigestBuilderService } from './personal-digest-builder.service';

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
      { createQueryBuilder: jest.fn(() => qb), count: jest.fn().mockResolvedValue(0) } as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      { find: jest.fn().mockResolvedValue([]) } as any,
      { count: jest.fn().mockResolvedValue(0) } as any,
      { count: jest.fn().mockResolvedValue(0) } as any,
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
      { create: jest.fn(), save: jest.fn() } as any,
      { create: jest.fn(), save: jest.fn() } as any,
      { buildProfile: jest.fn() } as any,
      { computeScore: jest.fn() } as any,
      { findOrCreateLinksBatch: jest.fn() } as any,
      { findOrCreate: jest.fn() } as any,
      { generateIntro: jest.fn() } as any,
      { renderHtml: jest.fn(), renderText: jest.fn() } as any,
      metrics as any,
      { findSelectedByUser: jest.fn().mockResolvedValue([]) } as any,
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

  it('caps daily selections at three per direction and reserves candidate slots without boosting score', async () => {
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
      { activatedSourceId: 'candidate-source', status: 'active' },
    ]);

    const scored = Array.from({ length: 7 }, (_, index) => ({
      candidate: {
        analysis: {
          articleId: `article-${index}`,
          article: { sourceId: index === 0 ? 'candidate-source' : 'source' },
        },
      },
      result: { eligible: true, score: 100 - index, breakdown: {} },
    }));

    const selected = await (service as any).selectDaily(scored, 3, 'user');

    expect(selected).toHaveLength(6);
    expect(
      selected.filter((item: any) => item.direction === DigestDirection.DISCOVER),
    ).toHaveLength(3);
    expect(selected.filter((item: any) => item.direction === DigestDirection.PROTECT)).toHaveLength(
      3,
    );
    expect(selected[0].candidate.analysis.article.sourceId).toBe('candidate-source');
  });
});
