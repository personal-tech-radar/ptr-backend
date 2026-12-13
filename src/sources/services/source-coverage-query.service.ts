import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TechnologyInterest } from '../../taxonomy/entities/technology-interest.entity';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { QuerySourceCoverageDto } from '../dto/query-source-coverage.dto';
import { SourceEvidenceProvenance } from '../entities/source-promotion-evidence.entity';
import { SourceDiscoveryOrigin } from '../entities/source-candidate.entity';

export interface SourceCoverageRow {
  technologyInterestId: string;
  name: string;
  kind: string;
  activeSources: number;
  degradedSources: number;
  disabledSources: number;
  candidateSources: number;
  observationCount: number;
  origin: SourceDiscoveryOrigin | null;
  discoveredAt: Date | null;
  provenance: SourceEvidenceProvenance | null;
}

@Injectable()
export class SourceCoverageQueryService {
  constructor(
    @InjectRepository(TechnologyInterest)
    private readonly taxonomyRepo: Repository<TechnologyInterest>,
  ) {}

  async findAll(query: QuerySourceCoverageDto): Promise<PaginatedResponseDto<SourceCoverageRow>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.taxonomyRepo
      .createQueryBuilder('taxonomy')
      .leftJoin('source_coverages', 'coverage', 'coverage."technologyInterestId" = taxonomy.id')
      .leftJoin('sources', 'source', 'source.id = coverage."sourceId" AND source."deletedAt" IS NULL')
      .leftJoin(
        'source_taxonomy_observations',
        'observation',
        'observation."sourceId" = source.id AND observation."technologyInterestId" = taxonomy.id',
      )
      .where('taxonomy."deletedAt" IS NULL')
      .select('taxonomy.id', 'technologyInterestId')
      .addSelect('taxonomy.name', 'name')
      .addSelect('taxonomy.kind', 'kind')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'active')`, 'activeSources')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'degraded')`, 'degradedSources')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'disabled')`, 'disabledSources')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.maturity = 'candidate')`, 'candidateSources')
      .addSelect('COALESCE(SUM(observation."observationCount"), 0)', 'observationCount')
      .addSelect('MAX(coverage.origin)', 'origin')
      .addSelect('MIN(coverage."discoveredAt")', 'discoveredAt')
      .addSelect('MAX(observation.provenance)', 'provenance')
      .groupBy('taxonomy.id');
    if (query.technologyInterestId)
      qb.andWhere('taxonomy.id = :taxonomyId', { taxonomyId: query.technologyInterestId });
    if (query.kind) qb.andWhere('taxonomy.kind = :kind', { kind: query.kind });
    if (query.sourceStatus) {
      qb.andWhere('(source.status = :sourceStatus OR source.id IS NULL)', {
        sourceStatus: query.sourceStatus,
      });
    }
    if (query.zeroActiveCoverage)
      qb.having(`COUNT(source.id) FILTER (WHERE source.status = 'active') = 0`);
    if (query.minActiveSources !== undefined) {
      qb.andHaving(`COUNT(source.id) FILTER (WHERE source.status = 'active') >= :minimum`, {
        minimum: query.minActiveSources,
      });
    }
    const rows = await qb.orderBy('taxonomy.name', 'ASC').getRawMany<Record<string, unknown>>();
    const total = rows.length;
    return {
      data: rows.slice((page - 1) * limit, page * limit).map((row) => ({
        technologyInterestId: String(row.technologyInterestId),
        name: String(row.name),
        kind: String(row.kind),
        activeSources: Number(row.activeSources),
        degradedSources: Number(row.degradedSources),
        disabledSources: Number(row.disabledSources),
        candidateSources: Number(row.candidateSources ?? 0),
        observationCount: Number(row.observationCount ?? 0),
        origin: (row.origin as SourceDiscoveryOrigin | null) ?? null,
        discoveredAt: row.discoveredAt ? new Date(String(row.discoveredAt)) : null,
        provenance: (row.provenance as SourceEvidenceProvenance | null) ?? null,
      })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
