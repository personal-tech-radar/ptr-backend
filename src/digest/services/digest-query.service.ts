import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { AdminQueryDigestDto } from '../dto/admin-query-digest.dto';
import { DigestResponseDto, toDigestResponseDto } from '../dto/digest-response.dto';
import { Digest, DigestDeliveryMode, DigestStatus } from '../entities/digest.entity';
import { DigestDeliveryFact } from '../entities/digest-delivery-fact.entity';
import { SourcePromotionService } from './source-promotion.service';

@Injectable()
export class DigestQueryService {
  constructor(
    @InjectRepository(Digest)
    private readonly digestRepo: Repository<Digest>,
    @InjectRepository(DigestDeliveryFact)
    private readonly deliveryFactRepo: Repository<DigestDeliveryFact>,
    private readonly sourcePromotionService: SourcePromotionService,
  ) {}

  async findById(id: string): Promise<Digest> {
    const digest = await this.digestRepo.findOne({ where: { id } });
    if (!digest) {
      throw new NotFoundException(`Digest ${id} not found`);
    }
    return digest;
  }

  async findAll(query: AdminQueryDigestDto): Promise<PaginatedResponseDto<DigestResponseDto>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    // Real FK join (Digest.userId -> users.id), not a cast-join trick — userId is a genuine uuid
    // column with a ManyToOne relation (see digest.entity.ts). leftJoin, not inner: userId is
    // nullable on the entity even though every row created going forward always has one.
    const qb = this.digestRepo
      .createQueryBuilder('digest')
      .leftJoinAndSelect('digest.user', 'user')
      .leftJoinAndSelect('digest.streamPages', 'streamPage')
      .leftJoinAndSelect('streamPage.stream', 'stream');

    if (query.type) {
      qb.andWhere('digest.type = :type', { type: query.type });
    }
    if (query.status) {
      qb.andWhere('digest.status = :status', { status: query.status });
    }
    if (query.email) {
      qb.andWhere('user.email ILIKE :email', { email: `%${query.email}%` });
    }

    const [digests, total] = await qb
      .orderBy('digest.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: digests.map(toDigestResponseDto),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findByIdWithItems(id: string): Promise<Digest> {
    const digest = await this.digestRepo.findOne({
      where: { id },
      relations: ['items', 'items.article', 'user', 'streamPages', 'streamPages.stream'],
    });
    if (!digest) {
      throw new NotFoundException(`Digest ${id} not found`);
    }
    return digest;
  }

  async markSent(digestId: string, recipientEmail?: string): Promise<void> {
    const sentAt = new Date();
    if (!recipientEmail) {
      await this.digestRepo.update(digestId, {
        status: DigestStatus.SENT,
        sentAt,
      });
      return;
    }

    await this.digestRepo.manager.transaction(async (manager) => {
      await manager.update(Digest, digestId, {
        status: DigestStatus.SENT,
        sentAt,
      });
      const digest = await manager.findOne(Digest, { where: { id: digestId } });
      if (!digest || digest.deliveryMode !== DigestDeliveryMode.SCHEDULED || !digest.userId) return;

      const deliveryFactInsert = await manager
        .getRepository(DigestDeliveryFact)
        .createQueryBuilder()
        .insert()
        .into(DigestDeliveryFact)
        .values({
          digestId: digest.id,
          userId: digest.userId,
          type: digest.type,
          periodKey: digest.periodKey,
          targetRecipientEmail: recipientEmail,
          firstSucceededAt: sentAt,
        })
        .orIgnore()
        .execute();
      // PostgreSQL may still expose an identifier for an ON CONFLICT DO NOTHING insert.
      // Only a newly affected row represents the first successful scheduled delivery.
      if (deliveryFactInsert?.raw?.length === 1 && this.sourcePromotionService) {
        await this.sourcePromotionService.recordDailyDelivery(manager, digest);
      }
    });
  }

  async markFailed(digestId: string): Promise<void> {
    await this.digestRepo.update(digestId, { status: DigestStatus.FAILED });
  }
}
