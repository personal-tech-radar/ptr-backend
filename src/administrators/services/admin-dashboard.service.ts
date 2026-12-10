import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Article } from '../../articles/entities/article.entity';
import { Digest, DigestStatus } from '../../digest/entities/digest.entity';
import { DigestDirection, DigestItem } from '../../digest/entities/digest-item.entity';
import { QueueService } from '../../queue/services/queue.service';
import {
  SourceCandidate,
  SourceCandidateStatus,
} from '../../sources/entities/source-candidate.entity';
import { Source, SourceMaturity, SourceStatus } from '../../sources/entities/source.entity';
import { User } from '../../users/entities/user.entity';
import {
  AdminDashboardCandidateMetricsDto,
  AdminDashboardDirectionMetricsDto,
  AdminDashboardOverviewDto,
  AdminDashboardSourceMetricsDto,
} from '../dto/admin-dashboard.dto';

// Aggregates the operational counters used by the administrator dashboard without mixing candidates into sources.
@Injectable()
export class AdminDashboardService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Source) private readonly sources: Repository<Source>,
    @InjectRepository(SourceCandidate) private readonly candidates: Repository<SourceCandidate>,
    @InjectRepository(Article) private readonly articles: Repository<Article>,
    @InjectRepository(Digest) private readonly digests: Repository<Digest>,
    @InjectRepository(DigestItem) private readonly digestItems: Repository<DigestItem>,
    private readonly queueService: QueueService,
  ) {}

  async overview(): Promise<AdminDashboardOverviewDto> {
    const [
      users,
      sources,
      sourceCandidates,
      articles,
      digests,
      queues,
      directions,
      sourceMetrics,
      candidateMetrics,
    ] = await Promise.all([
      this.users.count(),
      this.sources.count(),
      this.candidates.count(),
      this.articles.count(),
      this.digests.count(),
      this.queueService.summarizeQueues(),
      this.countDirections(),
      this.countSources(),
      this.countCandidates(),
    ]);
    const failedJobs = Object.values(
      queues as unknown as Record<string, { failed?: number }>,
    ).reduce((sum, counts) => sum + (counts.failed ?? 0), 0);
    return {
      users,
      sources,
      sourceCandidates,
      articles,
      digests,
      failedJobs,
      directions,
      sourceMetrics,
      candidateMetrics,
      generatedAt: new Date().toISOString(),
    };
  }

  private async countDirections(): Promise<AdminDashboardDirectionMetricsDto> {
    const rows = await this.digestItems
      .createQueryBuilder('item')
      .innerJoin('item.digest', 'digest')
      .select('item.direction', 'direction')
      .addSelect('COUNT(item.id)', 'count')
      .where('digest.status = :status', { status: DigestStatus.SENT })
      .andWhere('item.direction IN (:...directions)', {
        directions: [DigestDirection.DISCOVER, DigestDirection.PROTECT],
      })
      .groupBy('item.direction')
      .getRawMany<{ direction: DigestDirection; count: string }>();
    const counts = new Map(rows.map((row) => [row.direction, Number(row.count)]));
    return {
      discover: counts.get(DigestDirection.DISCOVER) ?? 0,
      protect: counts.get(DigestDirection.PROTECT) ?? 0,
    };
  }

  private async countSources(): Promise<AdminDashboardSourceMetricsDto> {
    const [total, active, candidate, degraded, disabled] = await Promise.all([
      this.sources.count(),
      this.sources.count({ where: { status: SourceStatus.ACTIVE } }),
      this.sources.count({ where: { maturity: SourceMaturity.CANDIDATE } }),
      this.sources.count({ where: { status: SourceStatus.DEGRADED } }),
      this.sources.count({ where: { status: SourceStatus.DISABLED } }),
    ]);
    return { total, active, candidate, degraded, disabled };
  }

  private async countCandidates(): Promise<AdminDashboardCandidateMetricsDto> {
    const [total, pending, verified, rejected, active] = await Promise.all([
      this.candidates.count(),
      this.candidates.count({ where: { status: SourceCandidateStatus.PENDING } }),
      this.candidates.count({ where: { status: SourceCandidateStatus.VERIFIED } }),
      this.candidates.count({ where: { status: SourceCandidateStatus.REJECTED } }),
      this.candidates.count({ where: { status: SourceCandidateStatus.ACTIVE } }),
    ]);
    return { total, pending, verified, rejected, active };
  }
}
