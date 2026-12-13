import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { QuerySourcePromotionEvidenceDto } from '../dto/query-source-promotion-evidence.dto';
import { SourcePromotionEvidence } from '../entities/source-promotion-evidence.entity';

export interface SourcePromotionEvidenceRow {
  id: string;
  sourceId: string;
  sourceName: string;
  articleId: string;
  articleTitle: string;
  digestId: string;
  digestPeriodKey: string;
  provenance: SourcePromotionEvidence['provenance'];
  firstSuccessAt: Date;
  evidenceCount: number;
  promotionProgress: number;
}

@Injectable()
export class SourcePromotionEvidenceQueryService {
  constructor(
    @InjectRepository(SourcePromotionEvidence)
    private readonly evidenceRepo: Repository<SourcePromotionEvidence>,
  ) {}

  async findAll(
    query: QuerySourcePromotionEvidenceDto,
  ): Promise<PaginatedResponseDto<SourcePromotionEvidenceRow>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.evidenceRepo
      .createQueryBuilder('evidence')
      .innerJoin('sources', 'source', 'source.id = evidence."sourceId"')
      .innerJoin('articles', 'article', 'article.id = evidence."articleId"')
      .innerJoin('digests', 'digest', 'digest.id = evidence."digestId"')
      .select('evidence.id', 'id')
      .addSelect('evidence."sourceId"', 'sourceId')
      .addSelect('source.name', 'sourceName')
      .addSelect('evidence."articleId"', 'articleId')
      .addSelect('article.title', 'articleTitle')
      .addSelect('evidence."digestId"', 'digestId')
      .addSelect('digest."periodKey"', 'digestPeriodKey')
      .addSelect('evidence.provenance', 'provenance')
      .addSelect('evidence."observedAt"', 'firstSuccessAt')
      .addSelect(
        '(SELECT COUNT(*) FROM "source_promotion_evidence" count_evidence WHERE count_evidence."sourceId" = evidence."sourceId")',
        'evidenceCount',
      )
      .where('source."deletedAt" IS NULL');
    if (query.sourceId) qb.andWhere('evidence."sourceId" = :sourceId', { sourceId: query.sourceId });

    const [rows, total] = await Promise.all([
      qb
        .orderBy('evidence."observedAt"', 'ASC')
        .skip((page - 1) * limit)
        .take(limit)
        .getRawMany<Record<string, unknown>>(),
      qb.clone().getCount(),
    ]);
    const data = rows.map((row) => {
      const evidenceCount = Number(row.evidenceCount ?? 0);
      return {
        ...row,
        firstSuccessAt: new Date(String(row.firstSuccessAt)),
        evidenceCount,
        promotionProgress: Math.min(3, evidenceCount),
      } as SourcePromotionEvidenceRow;
    });
    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }
}
