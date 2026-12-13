import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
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
  AdminDashboardPeriodMetricsDto,
  AdminDashboardSourceMetricsDto,
} from '../dto/admin-dashboard.dto';

// Aggregates all-time inventory and bounded operational periods without confusing current health with activity.
@Injectable()
export class AdminDashboardService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Source) private readonly sources: Repository<Source>,
    @InjectRepository(SourceCandidate) private readonly candidates: Repository<SourceCandidate>,
    @InjectRepository(Digest) private readonly digests: Repository<Digest>,
    @InjectRepository(DigestItem) private readonly digestItems: Repository<DigestItem>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly queueService: QueueService,
  ) {}

  async overview(
    selectedPeriod?: 'allTime' | '24h' | '7d' | '30d',
  ): Promise<AdminDashboardOverviewDto> {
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
      this.dataSource.query('SELECT COUNT(*)::int AS count FROM articles'),
      this.digests.count(),
      this.queueService.summarizeQueues(),
      this.countDirections(),
      this.countSources(),
      this.countCandidates(),
    ]);
    const failedJobs = Object.values(
      queues as unknown as Record<string, { failed?: number }>,
    ).reduce((sum, counts) => sum + (counts.failed ?? 0), 0);
    const [allTime, last24h, last7d, last30d] = await Promise.all([
      this.periodMetrics(null),
      this.periodMetrics('24 hours'),
      this.periodMetrics('7 days'),
      this.periodMetrics('30 days'),
    ]);
    return {
      users,
      sources,
      sourceCandidates,
      articles: Number(articles[0]?.count ?? 0),
      digests,
      failedJobs,
      selectedPeriod,
      backendHealth: { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
      queueHealth: queues as unknown as Record<string, Record<string, number>>,
      directions,
      sourceMetrics,
      candidateMetrics,
      allTime,
      last24h,
      last7d,
      last30d,
      generatedAt: new Date().toISOString(),
    };
  }

  private async periodMetrics(interval: string | null): Promise<AdminDashboardPeriodMetricsDto> {
    const row =
      (await this.dataSource.query(this.metricsSql(interval), interval ? [interval] : []))[0] ?? {};
    const n = (key: string) => Number(row[key] ?? 0);
    return {
      users: {
        registered: n('registered'),
        verified: n('verified'),
        onboarded: n('onboarded'),
        dau: n('dau'),
        wau: n('wau'),
        mau: n('mau'),
      },
      sources: {
        total: n('sources'),
        active: n('active_sources'),
        candidate: n('candidate_sources'),
        degraded: n('degraded_sources'),
        disabled: n('disabled_sources'),
      },
      candidates: {
        total: n('candidates'),
        pending: n('pending_candidates'),
        verified: n('verified_candidates'),
        rejected: n('rejected_candidates'),
        active: n('active_candidates'),
      },
      sourceTypes: { rss: n('rss_sources'), atom: n('atom_sources'), web: n('web_sources') },
      articles: {
        discovered: n('discovered_articles'),
        analyzed: n('analyzed_articles'),
        failed: n('failed_articles'),
        pending: n('pending_articles'),
      },
      digests: {
        sent: n('sent_digests'),
        failed: n('failed_digests'),
        skipped: n('skipped_digests'),
        directions: { discover: n('discover_items'), protect: n('protect_items') },
      },
      signals: {
        opens: n('opens'),
        saves: n('saves'),
        useful: n('useful'),
        notUseful: n('not_useful'),
      },
    };
  }

  private metricsSql(interval: string | null): string {
    const since = interval ? `"createdAt" >= NOW() - $1::interval` : 'TRUE';
    const currentSource = 'TRUE';
    const activity = interval ? `"openedAt" >= NOW() - $1::interval` : 'TRUE';
    const analysis = interval ? `aa."createdAt" >= NOW() - $1::interval` : 'TRUE';
    const digest = interval ? `d."createdAt" >= NOW() - $1::interval` : 'TRUE';
    return `SELECT
      (SELECT COUNT(*) FROM users WHERE ${since})::int registered,
      (SELECT COUNT(*) FROM users WHERE ${since} AND "emailVerifiedAt" IS NOT NULL)::int verified,
      (SELECT COUNT(*) FROM users WHERE ${since} AND "onboardingCompletedAt" IS NOT NULL)::int onboarded,
      (SELECT COUNT(DISTINCT "userId") FROM user_article_openings WHERE "openedAt" >= NOW() - INTERVAL '1 day')::int dau,
      (SELECT COUNT(DISTINCT "userId") FROM user_article_openings WHERE "openedAt" >= NOW() - INTERVAL '7 days')::int wau,
      (SELECT COUNT(DISTINCT "userId") FROM user_article_openings WHERE "openedAt" >= NOW() - INTERVAL '30 days')::int mau,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource})::int sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND status = 'active')::int active_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND maturity = 'candidate')::int candidate_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND status = 'degraded')::int degraded_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND status = 'disabled')::int disabled_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND type = 'rss')::int rss_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND type = 'atom')::int atom_sources,
      (SELECT COUNT(*) FROM sources WHERE ${currentSource} AND type = 'web')::int web_sources,
      (SELECT COUNT(*) FROM source_candidates WHERE ${since})::int candidates,
      (SELECT COUNT(*) FROM source_candidates WHERE ${since} AND status = 'pending')::int pending_candidates,
      (SELECT COUNT(*) FROM source_candidates WHERE ${since} AND status = 'verified')::int verified_candidates,
      (SELECT COUNT(*) FROM source_candidates WHERE ${since} AND status = 'rejected')::int rejected_candidates,
      (SELECT COUNT(*) FROM source_candidates WHERE ${since} AND status = 'active')::int active_candidates,
      (SELECT COUNT(*) FROM articles WHERE ${since})::int discovered_articles,
      (SELECT COUNT(*) FROM article_analyses aa WHERE ${analysis} AND aa."fullAnalysisAt" IS NOT NULL)::int analyzed_articles,
      (SELECT COUNT(*) FROM articles WHERE ${since} AND status = 'failed')::int failed_articles,
      (SELECT COUNT(*) FROM articles WHERE ${since} AND status IN ('new','pending_analysis'))::int pending_articles,
      (SELECT COUNT(*) FROM digests d WHERE ${digest} AND d.status = 'sent')::int sent_digests,
      (SELECT COUNT(*) FROM digests d WHERE ${digest} AND d.status = 'failed')::int failed_digests,
      (SELECT COUNT(*) FROM digests d WHERE ${digest} AND d.status = 'skipped_empty')::int skipped_digests,
      (SELECT COUNT(*) FROM digest_items i JOIN digests d ON d.id = i."digestId" WHERE ${digest} AND d.status = 'sent' AND i.direction = 'discover')::int discover_items,
      (SELECT COUNT(*) FROM digest_items i JOIN digests d ON d.id = i."digestId" WHERE ${digest} AND d.status = 'sent' AND i.direction = 'protect')::int protect_items,
      (SELECT COUNT(*) FROM user_article_openings WHERE ${activity})::int opens,
      (SELECT COUNT(*) FROM permanent_article_actions WHERE ${since} AND type = 'save')::int saves,
      (SELECT COUNT(*) FROM permanent_article_actions WHERE ${since} AND type = 'useful')::int useful,
      (SELECT COUNT(*) FROM permanent_article_actions WHERE ${since} AND type = 'not_useful')::int not_useful`;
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
