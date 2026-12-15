import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { SourceCoverage } from '../../sources/entities/source-coverage.entity';
import { Source, SourceStatus, SourceType } from '../../sources/entities/source.entity';
import { getLatestSourceFetchAt } from '../../sources/services/source-fetch-timing.util';
const DEFAULT_INGESTION_INTERVAL_HOURS = 12;

export interface DueSourceJob {
  sourceId: string;
  priority: number;
}

@Injectable()
export class IngestionScheduleService {
  constructor(
    @InjectRepository(SourceCoverage)
    private readonly coverageRepo: Repository<SourceCoverage>,
    @InjectRepository(Source)
    private readonly sourceRepo: Repository<Source>,
  ) {}

  async findDue(now = new Date()): Promise<DueSourceJob[]> {
    const coverages = await this.coverageRepo.find({
      relations: { source: true },
      where: {
        source: {
          type: In([SourceType.RSS, SourceType.ATOM, SourceType.WEB]),
          status: In([SourceStatus.CANDIDATE, SourceStatus.ACTIVE, SourceStatus.DEGRADED]),
          enabled: true,
        },
      },
    });
    const grouped = new Map<string, SourceCoverage[]>();
    for (const coverage of coverages) {
      grouped.set(coverage.sourceId, [...(grouped.get(coverage.sourceId) ?? []), coverage]);
    }

    const jobs: DueSourceJob[] = [];
    for (const [sourceId, sourceCoverages] of grouped) {
      const shortestHours = DEFAULT_INGESTION_INTERVAL_HOURS;
      const source = sourceCoverages[0].source;
      if (source.status === SourceStatus.DISABLED || source.enabled === false) continue;
      const last = getLatestSourceFetchAt(source.lastAttemptAt, source.lastSuccessfulFetchAt);
      if (last && now.getTime() - last.getTime() < shortestHours * 3_600_000) continue;
      jobs.push({
        sourceId,
        priority: 4,
      });
    }

    // Ingest uncovered legacy sources without inventing discovery provenance.
    const uncovered = await this.sourceRepo
      .createQueryBuilder('source')
      .where('source.enabled = true')
      .andWhere('source.status IN (:...statuses)', {
        statuses: [SourceStatus.CANDIDATE, SourceStatus.ACTIVE, SourceStatus.DEGRADED],
      })
      .andWhere('source.type IN (:...types)', {
        types: [SourceType.RSS, SourceType.ATOM, SourceType.WEB],
      })
      .andWhere('source.id NOT IN (SELECT coverage."sourceId" FROM source_coverages coverage)')
      .getMany();
    if (uncovered.length > 0) {
      for (const source of uncovered) {
        if (source.status === SourceStatus.DISABLED || source.enabled === false) continue;
        const last = getLatestSourceFetchAt(source.lastAttemptAt, source.lastSuccessfulFetchAt);
        if (last && now.getTime() - last.getTime() < 3_600_000) continue;
        jobs.push({
          sourceId: source.id,
          priority: 4,
        });
      }
    }
    return jobs;
  }
}
