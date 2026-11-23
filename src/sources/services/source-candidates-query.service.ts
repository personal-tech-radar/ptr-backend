import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { validate as uuidValidate } from 'uuid';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { SourceCandidateListQueryDto } from '../dto/source-candidate-list-query.dto';
import { SourceCandidate } from '../entities/source-candidate.entity';
import { SourcePromotionEvidence } from '../entities/source-promotion-evidence.entity';

@Injectable()
export class SourceCandidatesQueryService {
  constructor(
    @InjectRepository(SourceCandidate)
    private readonly candidateRepo: Repository<SourceCandidate>,
    @Optional()
    @InjectRepository(SourcePromotionEvidence)
    private readonly promotionEvidenceRepo?: Repository<SourcePromotionEvidence>,
  ) {}

  async findAll(
    query: SourceCandidateListQueryDto,
  ): Promise<PaginatedResponseDto<SourceCandidate>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.candidateRepo
      .createQueryBuilder('candidate')
      .leftJoinAndSelect('candidate.technologyInterest', 'technologyInterest')
      .leftJoinAndSelect('candidate.activatedSource', 'activatedSource');
    if (query.status) {
      qb.andWhere('candidate.status = :status', { status: query.status });
    }

    const [data, total] = await qb
      .orderBy('candidate.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    await this.attachPromotionProgress(data);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(id: string): Promise<SourceCandidate> {
    if (!uuidValidate(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }

    const candidate = await this.candidateRepo.findOne({
      where: { id },
      relations: { technologyInterest: true, activatedSource: true },
    });
    if (!candidate) {
      throw new NotFoundException(`Source candidate ${id} not found`);
    }
    await this.attachPromotionProgress([candidate]);
    return candidate;
  }

  private async attachPromotionProgress(candidates: SourceCandidate[]): Promise<void> {
    if (!this.promotionEvidenceRepo || candidates.length === 0) return;
    const sourceIds = candidates
      .map((candidate) => candidate.activatedSourceId)
      .filter((id): id is string => Boolean(id));
    if (sourceIds.length === 0) return;
    const rows = await this.promotionEvidenceRepo
      .createQueryBuilder('evidence')
      .select('evidence.sourceId', 'sourceId')
      .addSelect('COUNT(evidence.id)', 'count')
      .where('evidence.sourceId IN (:...sourceIds)', { sourceIds })
      .groupBy('evidence.sourceId')
      .getRawMany<{ sourceId: string; count: string }>();
    const counts = new Map(rows.map((row) => [row.sourceId, Math.min(3, Number(row.count))]));
    for (const candidate of candidates) {
      (candidate as SourceCandidate & { promotionProgress?: number | null }).promotionProgress =
        candidate.activatedSourceId ? (counts.get(candidate.activatedSourceId) ?? 0) : null;
    }
  }
}
