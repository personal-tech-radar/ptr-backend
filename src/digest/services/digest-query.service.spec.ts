import { NotFoundException } from '@nestjs/common';
import { DigestQueryService } from './digest-query.service';
import { Digest, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestDeliveryFact } from '../entities/digest-delivery-fact.entity';

describe('DigestQueryService', () => {
  let service: DigestQueryService;

  const validId = '123e4567-e89b-12d3-a456-426614174000';

  const mockQueryBuilder = {
    leftJoinAndSelect: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn(),
  };

  const mockDigestRepo = {
    findOne: jest.fn(),
    update: jest.fn(),
    createQueryBuilder: jest.fn(() => mockQueryBuilder),
  };
  const mockDeliveryFactQueryBuilder = {
    insert: jest.fn().mockReturnThis(),
    into: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    orIgnore: jest.fn().mockReturnThis(),
    execute: jest.fn(),
  };
  const mockDeliveryFactRepo = {
    createQueryBuilder: jest.fn(() => mockDeliveryFactQueryBuilder),
  };
  const mockSourcePromotionService = {
    recordDailyDelivery: jest.fn(),
  };
  const mockManager = {
    update: jest.fn(),
    findOne: jest.fn(),
    getRepository: jest.fn(() => mockDeliveryFactRepo),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDigestRepo.manager = {
      transaction: jest.fn(async (callback: (manager: typeof mockManager) => Promise<void>) =>
        callback(mockManager),
      ),
    };
    service = new DigestQueryService(
      mockDigestRepo as any,
      mockDeliveryFactRepo as any,
      mockSourcePromotionService as any,
    );
  });

  describe('findById', () => {
    it('returns the digest for a valid id', async () => {
      const digest = { id: validId } as Digest;
      mockDigestRepo.findOne.mockResolvedValue(digest);

      await expect(service.findById(validId)).resolves.toEqual(digest);
    });

    it('throws NotFoundException when no digest matches', async () => {
      mockDigestRepo.findOne.mockResolvedValue(null);

      await expect(service.findById(validId)).rejects.toThrow(NotFoundException);
    });
  });

  it('records only the first successful scheduled delivery fact', async () => {
    const digest = {
      id: validId,
      userId: 'user-1',
      type: DigestType.DAILY,
      periodKey: 'daily:2026-07-31',
      deliveryMode: 'scheduled',
    };
    mockManager.findOne.mockResolvedValue(digest);

    await service.markSent(validId, 'user@example.com');

    expect(mockManager.update).toHaveBeenCalledWith(
      Digest,
      validId,
      expect.objectContaining({ status: DigestStatus.SENT }),
    );
    expect(mockDeliveryFactRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(mockDeliveryFactQueryBuilder.insert).toHaveBeenCalledTimes(1);
    expect(mockDeliveryFactQueryBuilder.into).toHaveBeenCalledWith(DigestDeliveryFact);
    expect(mockDeliveryFactQueryBuilder.values).toHaveBeenCalledWith(
      expect.objectContaining({
        digestId: validId,
        targetRecipientEmail: 'user@example.com',
        type: DigestType.DAILY,
      }),
    );
    expect(mockDeliveryFactQueryBuilder.orIgnore).toHaveBeenCalledTimes(1);
    expect(mockDeliveryFactQueryBuilder.execute).toHaveBeenCalledTimes(1);
  });

  it('preserves the first timestamp and recipient when the same digest is sent again', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-31T09:00:00.000Z'));
    const digest = {
      id: validId,
      userId: 'user-1',
      type: DigestType.DAILY,
      periodKey: 'daily:2026-07-31',
      deliveryMode: 'scheduled',
    };
    const facts = new Map<string, { firstSucceededAt: Date; targetRecipientEmail: string }>();
    mockManager.findOne.mockResolvedValue(digest);
    type DeliveryFactInsert = {
      digestId: string;
      firstSucceededAt: Date;
      targetRecipientEmail: string;
    };
    mockDeliveryFactQueryBuilder.execute.mockImplementation(() => {
      const lastValuesCall = mockDeliveryFactQueryBuilder.values.mock.calls.at(-1) as
        | [DeliveryFactInsert]
        | undefined;
      const values = lastValuesCall?.[0];
      if (!values) return;
      if (!facts.has(values.digestId)) {
        facts.set(values.digestId, {
          firstSucceededAt: values.firstSucceededAt,
          targetRecipientEmail: values.targetRecipientEmail,
        });
      }
    });

    await service.markSent(validId, 'first@example.com');
    const firstFact = facts.get(validId);
    jest.advanceTimersByTime(60_000);
    await service.markSent(validId, 'retry@example.com');

    expect(facts.get(validId)).toEqual(firstFact);
    expect(facts.get(validId)).toEqual({
      firstSucceededAt: new Date('2026-07-31T09:00:00.000Z'),
      targetRecipientEmail: 'first@example.com',
    });
    jest.useRealTimers();
  });

  it('does not record promotion evidence when a delivery fact insert is ignored', async () => {
    const digest = {
      id: validId,
      userId: 'user-1',
      type: DigestType.DAILY,
      periodKey: 'daily:2026-07-31',
      deliveryMode: 'scheduled',
    };
    mockManager.findOne.mockResolvedValue(digest);
    mockDeliveryFactQueryBuilder.execute
      .mockResolvedValueOnce({ raw: [{}], identifiers: [{ id: 'fact-1' }] })
      .mockResolvedValueOnce({ raw: [], identifiers: [{ id: 'fact-1' }] });

    await service.markSent(validId, 'first@example.com');
    await service.markSent(validId, 'retry@example.com');

    expect(mockSourcePromotionService.recordDailyDelivery).toHaveBeenCalledTimes(1);
  });

  describe('findAll', () => {
    it('joins the recipient user and applies no filters, paginating using default params', async () => {
      mockQueryBuilder.getManyAndCount.mockResolvedValue([[], 0]);

      const result = await service.findAll({ page: 1, limit: 20 });

      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith('digest.user', 'user');
      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'digest.streamPages',
        'streamPage',
      );
      expect(mockQueryBuilder.leftJoinAndSelect).toHaveBeenCalledWith(
        'streamPage.stream',
        'stream',
      );
      expect(mockQueryBuilder.andWhere).not.toHaveBeenCalled();
      expect(mockQueryBuilder.orderBy).toHaveBeenCalledWith('digest.createdAt', 'DESC');
      expect(mockQueryBuilder.skip).toHaveBeenCalledWith(0);
      expect(mockQueryBuilder.take).toHaveBeenCalledWith(20);
      expect(result.meta).toEqual({ total: 0, page: 1, limit: 20, totalPages: 0 });
    });

    it('filters by type when provided', async () => {
      mockQueryBuilder.getManyAndCount.mockResolvedValue([[], 0]);

      await service.findAll({ page: 1, limit: 20, type: DigestType.DAILY });

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith('digest.type = :type', {
        type: DigestType.DAILY,
      });
    });

    it('filters by status when provided', async () => {
      mockQueryBuilder.getManyAndCount.mockResolvedValue([[], 0]);

      await service.findAll({ page: 1, limit: 20, status: DigestStatus.SENT });

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith('digest.status = :status', {
        status: DigestStatus.SENT,
      });
    });

    it('filters by recipient email via the joined user table when provided', async () => {
      mockQueryBuilder.getManyAndCount.mockResolvedValue([[], 0]);

      await service.findAll({ page: 1, limit: 20, email: 'jane' });

      expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith('user.email ILIKE :email', {
        email: '%jane%',
      });
    });

    it('maps entities to the response shape, including the joined userId/userEmail, and computes pagination math', async () => {
      const digest = {
        id: validId,
        userId: 'user-1',
        user: { email: 'jane@example.com' },
        type: DigestType.DAILY,
        periodStart: new Date('2026-01-01'),
        periodEnd: new Date('2026-01-02'),
        subject: 'Subject',
        status: DigestStatus.SENT,
        deliveryMode: 'scheduled',
        triggeringAdministratorId: null,
        actualRecipientEmail: null,
        sentAt: new Date('2026-01-02'),
        createdAt: new Date('2026-01-01'),
        streamPages: [
          {
            id: 'page-1',
            streamId: 'stream-1',
            stream: { key: 'security', name: 'Security' },
          },
        ],
      } as unknown as Digest;
      mockQueryBuilder.getManyAndCount.mockResolvedValue([[digest], 21]);

      const result = await service.findAll({ page: 2, limit: 20 });

      expect(mockQueryBuilder.skip).toHaveBeenCalledWith(20);
      expect(result.data).toEqual([
        {
          id: validId,
          userId: 'user-1',
          userEmail: 'jane@example.com',
          type: DigestType.DAILY,
          periodStart: digest.periodStart,
          periodEnd: digest.periodEnd,
          subject: 'Subject',
          status: DigestStatus.SENT,
          deliveryMode: 'scheduled',
          triggeringAdministratorId: null,
          actualRecipientEmail: null,
          sentAt: digest.sentAt,
          createdAt: digest.createdAt,
          streamPages: [
            {
              id: 'page-1',
              streamId: 'stream-1',
              streamKey: 'security',
              streamName: 'Security',
              url: 'http://localhost:3000/digest-stream/page-1',
            },
          ],
        },
      ]);
      expect(result.meta).toEqual({ total: 21, page: 2, limit: 20, totalPages: 2 });
    });
  });

  describe('findByIdWithItems', () => {
    it('returns the digest with items, article, and user relations loaded', async () => {
      const digest = { id: validId, items: [] } as unknown as Digest;
      mockDigestRepo.findOne.mockResolvedValue(digest);

      await expect(service.findByIdWithItems(validId)).resolves.toEqual(digest);
      expect(mockDigestRepo.findOne).toHaveBeenCalledWith({
        where: { id: validId },
        relations: ['items', 'items.article', 'user', 'streamPages', 'streamPages.stream'],
      });
    });

    it('throws NotFoundException when no digest matches', async () => {
      mockDigestRepo.findOne.mockResolvedValue(null);

      await expect(service.findByIdWithItems(validId)).rejects.toThrow(NotFoundException);
    });
  });
});
