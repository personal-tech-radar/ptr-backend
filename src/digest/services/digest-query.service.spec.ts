import { NotFoundException } from '@nestjs/common';
import { DigestQueryService } from './digest-query.service';
import { Digest, DigestStatus, DigestType } from '../entities/digest.entity';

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
  const mockDeliveryFactRepo = { upsert: jest.fn() };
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
    service = new DigestQueryService(mockDigestRepo as any, mockDeliveryFactRepo as any);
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
    expect(mockDeliveryFactRepo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        digestId: validId,
        targetRecipientEmail: 'user@example.com',
        type: DigestType.DAILY,
      }),
      ['digestId'],
    );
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
