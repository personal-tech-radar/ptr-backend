import { DigestDirection } from '../entities/digest-item.entity';
import { ArticleDirectionBackfillService } from './article-direction-backfill.service';

describe('ArticleDirectionBackfillService', () => {
  const analysis = {
    articleId: 'article-1',
    fullAnalysisAt: new Date(),
    invalidatedAt: null,
    article: {
      status: 'analyzed',
      publishedAt: new Date(),
      deletedAt: null,
      rawContent: 'x'.repeat(300),
      contentExtractionConfig: { method: 'readability' },
      source: {},
    },
  } as any;

  function make() {
    const analysisRepo = { find: jest.fn().mockResolvedValue([analysis]) };
    const directionRepo = { find: jest.fn().mockResolvedValue([]), upsert: jest.fn() };
    const userRepo = { find: jest.fn().mockResolvedValue([{ id: 'user-1' }]) };
    const taxonomy = { findSelectedByUser: jest.fn().mockResolvedValue([]) };
    const ai = { classifyDirection: jest.fn().mockResolvedValue(DigestDirection.DISCOVER) };
    return { service: new ArticleDirectionBackfillService(analysisRepo as any, directionRepo as any, userRepo as any, taxonomy as any, ai as any), analysisRepo, directionRepo, ai };
  }

  it('classifies a newly analyzed article once and persists it', async () => {
    const { service, directionRepo, ai } = make();
    await expect(service.runOnce()).resolves.toMatchObject({ classified: 1, failed: 0 });
    expect(ai.classifyDirection).toHaveBeenCalledTimes(1);
    expect(directionRepo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', articleId: 'article-1', direction: DigestDirection.DISCOVER }),
      ['userId', 'articleId'],
    );
  });

  it('leaves the article retryable when the provider fails', async () => {
    const { service, directionRepo, ai } = make();
    ai.classifyDirection.mockRejectedValue(new Error('provider unavailable'));
    await expect(service.runOnce()).resolves.toMatchObject({ classified: 0, failed: 1 });
    expect(directionRepo.upsert).not.toHaveBeenCalled();
  });
});
