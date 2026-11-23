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
  streamId: string | null;
  streamKey: string | null;
  activeSources: number;
  degradedSources: number;
  disabledSources: number;
  observationCount: number;
  origin: SourceDiscoveryOrigin | null;
  discoveredAt: Date | null;
  provenance: SourceEvidenceProvenance | null;
}

interface RawSourceCoverageRow extends Omit<
  SourceCoverageRow,
  'activeSources' | 'degradedSources' | 'disabledSources' | 'observationCount' | 'discoveredAt'
> {
  activeSources: string | number;
  degradedSources: string | number;
  disabledSources: string | number;
  observationCount: string | number;
  origin: SourceDiscoveryOrigin | null;
  discoveredAt: Date | string | null;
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
      .innerJoin(
        'content_streams',
        'stream',
        `(taxonomy.kind = 'technology' OR stream.key NOT IN ('releases_and_changes', 'security'))`,
      )
      .leftJoin(
        'source_coverages',
        'coverage',
        'coverage."technologyInterestId" = taxonomy.id AND coverage."contentStreamId" = stream.id',
      )
      .leftJoin(
        'sources',
        'source',
        'source.id = coverage."sourceId" AND source."deletedAt" IS NULL',
      )
      .leftJoin(
        'source_taxonomy_observations',
        'observation',
        'observation."sourceId" = source.id AND observation."technologyInterestId" = taxonomy.id',
      )
      .where('taxonomy."deletedAt" IS NULL')
      .andWhere('stream.enabled = true')
      .select('taxonomy.id', 'technologyInterestId')
      .addSelect('taxonomy.name', 'name')
      .addSelect('taxonomy.kind', 'kind')
      .addSelect('stream.id', 'streamId')
      .addSelect('stream.key', 'streamKey')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'active')`, 'activeSources')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'degraded')`, 'degradedSources')
      .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'disabled')`, 'disabledSources')
      .addSelect('COALESCE(SUM(observation."observationCount"), 0)', 'observationCount')
      .addSelect('MAX(coverage.origin)', 'origin')
      .addSelect('MIN(coverage."discoveredAt")', 'discoveredAt')
      .addSelect('MAX(observation.provenance)', 'provenance')
      .groupBy('taxonomy.id')
      .addGroupBy('stream.id');

    if (query.technologyInterestId)
      qb.andWhere('taxonomy.id = :taxonomyId', { taxonomyId: query.technologyInterestId });
    if (query.streamId) qb.andWhere('stream.id = :streamId', { streamId: query.streamId });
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

    const streamRows = await qb
      .orderBy('taxonomy.name', 'ASC')
      .addOrderBy('stream.sortOrder', 'ASC')
      .getRawMany<RawSourceCoverageRow>();

    // Candidate coverage may intentionally have no legacy content stream.
    const taxonomyOnlyRows = query.streamId
      ? []
      : await (async () => {
          const taxonomyOnlyQb = this.taxonomyRepo
            .createQueryBuilder('taxonomy')
            .innerJoin(
              'source_coverages',
              'coverage',
              'coverage."technologyInterestId" = taxonomy.id AND coverage."contentStreamId" IS NULL',
            )
            .leftJoin(
              'sources',
              'source',
              'source.id = coverage."sourceId" AND source."deletedAt" IS NULL',
            )
            .leftJoin(
              'source_taxonomy_observations',
              'observation',
              'observation."sourceId" = source.id AND observation."technologyInterestId" = taxonomy.id',
            )
            .where('taxonomy."deletedAt" IS NULL')
            .select('taxonomy.id', 'technologyInterestId')
            .addSelect('taxonomy.name', 'name')
            .addSelect('taxonomy.kind', 'kind')
            .addSelect('NULL', 'streamId')
            .addSelect('NULL', 'streamKey')
            .addSelect(`COUNT(source.id) FILTER (WHERE source.status = 'active')`, 'activeSources')
            .addSelect(
              `COUNT(source.id) FILTER (WHERE source.status = 'degraded')`,
              'degradedSources',
            )
            .addSelect(
              `COUNT(source.id) FILTER (WHERE source.status = 'disabled')`,
              'disabledSources',
            )
            .addSelect('COALESCE(SUM(observation."observationCount"), 0)', 'observationCount')
            .addSelect('MAX(coverage.origin)', 'origin')
            .addSelect('MIN(coverage."discoveredAt")', 'discoveredAt')
            .addSelect('MAX(observation.provenance)', 'provenance')
            .groupBy('taxonomy.id');

          if (query.technologyInterestId)
            taxonomyOnlyQb.andWhere('taxonomy.id = :taxonomyId', {
              taxonomyId: query.technologyInterestId,
            });
          if (query.kind) taxonomyOnlyQb.andWhere('taxonomy.kind = :kind', { kind: query.kind });
          if (query.sourceStatus) {
            taxonomyOnlyQb.andWhere('(source.status = :sourceStatus OR source.id IS NULL)', {
              sourceStatus: query.sourceStatus,
            });
          }
          if (query.zeroActiveCoverage)
            taxonomyOnlyQb.having(`COUNT(source.id) FILTER (WHERE source.status = 'active') = 0`);
          if (query.minActiveSources !== undefined) {
            taxonomyOnlyQb.andHaving(
              `COUNT(source.id) FILTER (WHERE source.status = 'active') >= :minimum`,
              { minimum: query.minActiveSources },
            );
          }
          return taxonomyOnlyQb.getRawMany<RawSourceCoverageRow>();
        })();

    const all = [...streamRows, ...taxonomyOnlyRows].sort((left, right) => {
      const nameOrder = String(left.name).localeCompare(String(right.name));
      if (nameOrder !== 0) return nameOrder;
      return String(left.streamKey ?? '').localeCompare(String(right.streamKey ?? ''));
    });
    const total = all.length;
    const data = all.slice((page - 1) * limit, page * limit).map((row) => ({
      ...row,
      streamId: row.streamId ?? null,
      streamKey: row.streamKey ?? null,
      activeSources: Number(row.activeSources),
      degradedSources: Number(row.degradedSources),
      disabledSources: Number(row.disabledSources),
      observationCount: Number(row.observationCount ?? 0),
      origin: row.origin ?? null,
      discoveredAt: row.discoveredAt ? new Date(row.discoveredAt) : null,
      provenance: row.provenance ?? null,
    })) as SourceCoverageRow[];
    return { data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }
}
