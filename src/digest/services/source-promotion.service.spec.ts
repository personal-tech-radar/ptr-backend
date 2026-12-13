import { Digest, DigestType } from '../entities/digest.entity';
import { SourcePromotionService } from './source-promotion.service';

describe('SourcePromotionService', () => {
  it('counts an article only once when it appears in multiple scheduled Dailies', async () => {
    const evidenceInsert = {
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest
        .fn()
        .mockResolvedValueOnce({ raw: [{ id: 'evidence-1' }] })
        .mockResolvedValueOnce({ raw: [] }),
    };
    const taxonomyInsert = {
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      onConflict: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({}),
    };
    const updateQuery = {
      execute: jest.fn().mockResolvedValue({}),
    };
    const manager = {
      find: jest.fn().mockResolvedValue([
        {
          articleId: 'article-1',
          matchedTechnologyInterestIds: ['technology-1'],
          matchedInterestIds: [],
        },
      ]),
      findOne: jest.fn().mockResolvedValue({ id: 'article-1', sourceId: 'source-1' }),
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce({ insert: jest.fn().mockReturnValue(evidenceInsert) })
        .mockReturnValueOnce({ insert: jest.fn().mockReturnValue(taxonomyInsert) })
        .mockReturnValueOnce({ insert: jest.fn().mockReturnValue(evidenceInsert) })
        .mockReturnValueOnce({ update: jest.fn().mockReturnValue(updateQuery) }),
      query: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SourcePromotionService();
    const digest = { id: 'digest-1', type: DigestType.DAILY, userId: 'user-1' } as Digest;

    await service.recordDailyDelivery(manager as never, digest);
    await service.recordDailyDelivery(manager as never, { ...digest, id: 'digest-2' });

    expect(taxonomyInsert.execute).toHaveBeenCalledTimes(1);
    expect(evidenceInsert.execute).toHaveBeenCalledTimes(2);
  });
});
