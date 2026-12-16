import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, JobType, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { DigestType } from '../../digest/entities/digest.entity';
import {
  ADMIN_JOB_STATES,
  AdminJobDto,
  AdminJobsResponseDto,
  AdminJobsSummaryDto,
  AdminQueueName,
  AdminJobType,
  AdminJobResult,
} from '../dto/admin-jobs.dto';
import {
  TaxonomySourceDiscoveryRequest,
  TaxonomySourceDiscoveryStatus,
} from '../../taxonomy/entities/taxonomy-source-discovery-request.entity';

export const QUEUE_FEED_FETCH = 'feed-fetch';
export const QUEUE_ARTICLE_ANALYSIS = 'article-analysis';
export const QUEUE_DIGEST = 'digest';
// Isolated browser work prevents hangs from blocking normal queues.
export const QUEUE_WEB_SOURCE_BROWSER_FETCH = 'web-source-browser-fetch';
// Taxonomy discovery has its own worker pool.
export const QUEUE_TAXONOMY_SOURCE_DISCOVERY = 'taxonomy-source-discovery';

// Bound browser-worker concurrency.
export const PLAYWRIGHT_QUEUE_CONCURRENCY = parseInt(
  process.env.PLAYWRIGHT_QUEUE_CONCURRENCY || '1',
  10,
);

// Bound taxonomy-discovery concurrency.
export const TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY = parseInt(
  process.env.TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY || '2',
  10,
);

export interface PreparedArticleAnalysisRetry {
  jobId: string;
  created: boolean;
  state: string;
}

export type PreparedTaxonomyDiscoveryRetry = PreparedArticleAnalysisRetry;

// Bound digest fan-out across persistence, scoring, and mail delivery.
export const DIGEST_QUEUE_CONCURRENCY = parseInt(process.env.DIGEST_QUEUE_CONCURRENCY || '5', 10);

export function getUtcWeekKey(date = new Date()): string {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

@Injectable()
export class QueueService {
  private readonly fetchSourceRetryLocks = new Map<string, Promise<PreparedArticleAnalysisRetry>>();

  constructor(
    @InjectQueue(QUEUE_FEED_FETCH) private readonly feedFetchQueue: Queue,
    @InjectQueue(QUEUE_ARTICLE_ANALYSIS)
    private readonly articleAnalysisQueue: Queue,
    @InjectQueue(QUEUE_DIGEST) private readonly digestQueue: Queue,
    @InjectQueue(QUEUE_WEB_SOURCE_BROWSER_FETCH)
    private readonly webSourceBrowserFetchQueue: Queue,
    @InjectQueue(QUEUE_TAXONOMY_SOURCE_DISCOVERY)
    private readonly taxonomySourceDiscoveryQueue: Queue,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async addFetchSourceJob(
    sourceId: string,
    priority = 4,
    bucket = Math.floor(Date.now() / 300_000),
  ): Promise<void> {
    await this.feedFetchQueue.add(
      'fetch-source',
      { sourceId },
      { jobId: `source-${sourceId}-${bucket}`, priority },
    );
  }

  async prepareFetchSourceRetry(
    sourceId: string,
    bucket = Math.floor(Date.now() / 300_000),
  ): Promise<PreparedArticleAnalysisRetry> {
    const jobId = `source-${sourceId}-${bucket}`;
    const inFlight = this.fetchSourceRetryLocks.get(jobId);
    if (inFlight) {
      const result = await inFlight;
      return { ...result, created: false };
    }
    const operation = this.prepareFetchSourceRetryLocked(sourceId, bucket);
    this.fetchSourceRetryLocks.set(jobId, operation);
    try {
      return await operation;
    } finally {
      if (this.fetchSourceRetryLocks.get(jobId) === operation) {
        this.fetchSourceRetryLocks.delete(jobId);
      }
    }
  }

  private async prepareFetchSourceRetryLocked(
    sourceId: string,
    bucket: number,
  ): Promise<PreparedArticleAnalysisRetry> {
    const jobId = `source-${sourceId}-${bucket}`;
    const retained = await this.feedFetchQueue.getJob(jobId);
    if (retained) {
      const state = await retained.getState();
      if (['completed', 'failed'].includes(state)) {
        await retained.remove();
      } else {
        return { jobId, created: false, state };
      }
    }
    const job = await this.feedFetchQueue.add('fetch-source', { sourceId }, { jobId, priority: 4 });
    return { jobId: String(job.id), created: true, state: 'waiting' };
  }

  async addAnalyzeArticleJob(articleId: string): Promise<void> {
    await this.articleAnalysisQueue.add(
      'analyze-article',
      { articleId },
      { jobId: `article-${articleId}` },
    );
  }

  async prepareAnalyzeArticleRetry(articleId: string): Promise<PreparedArticleAnalysisRetry> {
    const jobId = `article-${articleId}`;
    const retained = await this.articleAnalysisQueue.getJob(jobId);
    if (retained) {
      const state = await retained.getState();
      if (['completed', 'failed'].includes(state)) {
        await retained.remove();
      } else {
        return { jobId, created: false, state };
      }
    }

    const job = await this.articleAnalysisQueue.add(
      'analyze-article',
      { articleId },
      // Delay until the PostgreSQL retry state is committed.
      { jobId, delay: 30_000 },
    );
    return { jobId: String(job.id), created: true, state: 'delayed' };
  }

  async activatePreparedArticleAnalysisRetry(jobId: string): Promise<void> {
    const job = await this.articleAnalysisQueue.getJob(jobId);
    if (!job) throw new Error(`Prepared article-analysis job ${jobId} is missing`);
    if ((await job.getState()) === 'delayed') await job.promote();
  }

  async compensatePreparedArticleAnalysisRetry(jobId: string): Promise<void> {
    const job = await this.articleAnalysisQueue.getJob(jobId);
    if (!job) return;
    const state = await job.getState();
    if (['waiting', 'delayed', 'paused', 'prioritized'].includes(state)) {
      await job.remove();
    }
  }

  async hasArticleAnalysisRetryJob(jobId: string): Promise<boolean> {
    return Boolean(await this.articleAnalysisQueue.getJob(jobId));
  }

  async addDigestSweepJob(bucket = Math.floor(Date.now() / 300_000)): Promise<void> {
    await this.digestQueue.add('digest-sweep', {}, { jobId: `digest-sweep-${bucket}` });
  }

  async addSendPersonalDigestJob(
    userId: string,
    type: DigestType,
    periodKey?: string,
  ): Promise<void> {
    const safePeriodKey = periodKey?.replace(/[^a-zA-Z0-9_-]/g, '-');
    const jobId = `digest-${userId}-${type}-${safePeriodKey ?? Math.floor(Date.now() / 300_000)}`;
    const retained = await this.digestQueue.getJob(jobId);
    if (retained && ['completed', 'failed'].includes(await retained.getState())) {
      await retained.remove();
    }
    await this.digestQueue.add('send-personal-digest', { userId, type, periodKey }, { jobId });
  }

  async addBrowserFetchSourceJob(sourceId: string, attemptId?: string): Promise<void> {
    await this.webSourceBrowserFetchQueue.add(
      'browser-fetch-source',
      { sourceId, attemptId },
      {
        jobId: `browser-source-${sourceId}-${Math.floor(Date.now() / 300_000)}`,
      },
    );
  }

  async addTaxonomySourceDiscoveryJob(
    technologyInterestId: string,
    userId?: string,
  ): Promise<void> {
    await this.taxonomySourceDiscoveryQueue.add(
      'discover-taxonomy-sources',
      { technologyInterestId, userId },
      { jobId: `taxonomy-${technologyInterestId}` },
    );
  }

  async prepareTaxonomySourceDiscoveryRetry(
    technologyInterestId: string,
    userId?: string,
  ): Promise<PreparedTaxonomyDiscoveryRetry> {
    const jobId = `taxonomy-${technologyInterestId}`;
    const retained = await this.taxonomySourceDiscoveryQueue.getJob(jobId);
    if (retained) {
      const state = await retained.getState();
      if (['completed', 'failed'].includes(state)) {
        await retained.remove();
      } else {
        return { jobId, created: false, state };
      }
    }
    const job = await this.taxonomySourceDiscoveryQueue.add(
      'discover-taxonomy-sources',
      { technologyInterestId, userId },
      { jobId, delay: 30_000 },
    );
    return { jobId: String(job.id), created: true, state: 'delayed' };
  }

  async activatePreparedTaxonomySourceDiscoveryRetry(jobId: string): Promise<void> {
    const job = await this.taxonomySourceDiscoveryQueue.getJob(jobId);
    if (!job) throw new Error(`Prepared taxonomy-discovery job ${jobId} is missing`);
    if ((await job.getState()) === 'delayed') await job.promote();
  }

  async compensatePreparedTaxonomySourceDiscoveryRetry(jobId: string): Promise<void> {
    const job = await this.taxonomySourceDiscoveryQueue.getJob(jobId);
    if (!job) return;
    const state = await job.getState();
    if (['waiting', 'delayed', 'paused', 'prioritized'].includes(state)) await job.remove();
  }

  async hasTaxonomySourceDiscoveryRetryJob(jobId: string): Promise<boolean> {
    return Boolean(await this.taxonomySourceDiscoveryQueue.getJob(jobId));
  }

  async addProcessSourceCandidateJob(candidateId: string): Promise<void> {
    await this.taxonomySourceDiscoveryQueue.add(
      'process-source-candidate',
      { candidateId },
      { jobId: `candidate-${candidateId}` },
    );
  }

  async addTechnicalHistoryCleanupJob(weekKey = getUtcWeekKey()): Promise<void> {
    await this.feedFetchQueue.add(
      'cleanup-technical-history',
      {},
      { jobId: `technical-cleanup-${weekKey}` },
    );
  }

  async addResendDigestJob(digestId: string): Promise<void> {
    const jobId = `resend-${digestId}`;
    const retained = await this.digestQueue.getJob(jobId);
    if (retained) {
      const state = await retained.getState();
      if (!['completed', 'failed'].includes(state)) return;
      await retained.remove();
    }
    await this.digestQueue.add('resend-digest', { digestId }, { jobId });
  }

  async listFailedJobs(queueName?: string, page = 1, limit = 20) {
    const queues = this.queueEntries().filter(([name]) => !queueName || name === queueName);
    const start = (Math.max(1, page) - 1) * Math.min(100, Math.max(1, limit));
    const end = start + Math.min(100, Math.max(1, limit)) - 1;
    const data = (
      await Promise.all(
        queues.map(async ([name, queue]) =>
          (await queue.getFailed(start, end)).map((job) => ({
            queue: name,
            id: String(job.id),
            name: job.name,
            failedReason: job.failedReason,
            attemptsMade: job.attemptsMade,
            timestamp: job.timestamp,
          })),
        ),
      )
    ).flat();
    return { data, meta: { page, limit, total: data.length, totalPages: data.length ? page : 0 } };
  }

  async listJobs(
    queueName?: AdminQueueName,
    state?: (typeof ADMIN_JOB_STATES)[number],
    page = 1,
    limit = 20,
    jobType?: AdminJobType,
  ): Promise<AdminJobsResponseDto> {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const states = state ? [state] : [...ADMIN_JOB_STATES];
    const entries = this.queueEntries().filter(([name]) => !queueName || name === queueName);
    const jobs = (
      await Promise.all(
        entries.map(async ([queue, bullQueue]) => {
          const records = await bullQueue.getJobs(states as JobType[], 0, -1);
          return Promise.all(
            records
              .filter((job) => !jobType || job.name === jobType)
              .map((job) => this.toAdminJob(queue, job)),
          );
        }),
      )
    )
      .flat()
      .sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id));
    const start = (safePage - 1) * safeLimit;
    return {
      data: jobs.slice(start, start + safeLimit),
      meta: {
        page: safePage,
        limit: safeLimit,
        total: jobs.length,
        totalPages: jobs.length ? Math.ceil(jobs.length / safeLimit) : 0,
      },
    };
  }

  async getJob(queueName: string, jobId: string): Promise<AdminJobDto | null> {
    const queue = this.queueEntries().find(([name]) => name === queueName)?.[1];
    if (!queue) return null;
    const job = await queue.getJob(jobId);
    return job ? this.toAdminJob(queueName as AdminQueueName, job) : null;
  }

  async summarizeQueues(): Promise<AdminJobsSummaryDto> {
    const entries = this.queueEntries();
    const results = await Promise.all(
      entries.map(
        async ([name, queue]) =>
          [
            name,
            await queue.getJobCounts(
              'waiting',
              'active',
              'completed',
              'failed',
              'delayed',
              'paused',
              'prioritized',
            ),
          ] as const,
      ),
    );
    return Object.fromEntries(results) as unknown as AdminJobsSummaryDto;
  }

  async cancelPendingJob(queueName: string, jobId: string): Promise<boolean> {
    const queue = this.queueEntries().find(([name]) => name === queueName)?.[1];
    if (!queue) return false;
    const job = await queue.getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    if (!['waiting', 'delayed', 'paused', 'prioritized'].includes(state)) return false;
    await job.remove();
    const jobData: unknown = job.data;
    const technologyInterestId =
      typeof jobData === 'object' && jobData !== null && 'technologyInterestId' in jobData
        ? jobData.technologyInterestId
        : undefined;
    if (
      queueName === QUEUE_TAXONOMY_SOURCE_DISCOVERY &&
      job.name === 'discover-taxonomy-sources' &&
      typeof technologyInterestId === 'string'
    ) {
      await this.dataSource.transaction(async (manager) => {
        const request = await manager.findOne(TaxonomySourceDiscoveryRequest, {
          where: { technologyInterestId },
          lock: { mode: 'pessimistic_write' },
        });
        if (request?.status === TaxonomySourceDiscoveryStatus.QUEUED) {
          // Preserve lastScheduledAt so automatic discovery still observes its cooldown.
          request.status = TaxonomySourceDiscoveryStatus.FAILED;
          request.failedAt = new Date();
          request.lastError = 'Cancelled by administrator';
          await manager.save(TaxonomySourceDiscoveryRequest, request);
        }
      });
    }
    return true;
  }

  private async toAdminJob(queue: string, job: Job): Promise<AdminJobDto> {
    const data = job.data as unknown as Record<string, unknown>;
    const reference = Object.entries({
      source: data.sourceId,
      article: data.articleId,
      candidate: data.candidateId,
      taxonomy: data.technologyInterestId,
      digest: data.digestId,
      user: data.userId,
    }).find(([, id]) => typeof id === 'string');
    const state = await job.getState();
    const attemptErrors = Array.isArray(job.stacktrace)
      ? job.stacktrace.filter((entry): entry is string => typeof entry === 'string')
      : [];
    return {
      queue: queue as AdminQueueName,
      id: String(job.id),
      type: job.name as AdminJobType,
      name: job.name as AdminJobType,
      state: state as AdminJobDto['state'],
      timestamp: job.timestamp,
      processedOn: job.processedOn ?? null,
      finishedOn: job.finishedOn ?? null,
      attemptsMade: job.attemptsMade,
      attempts: job.opts.attempts ?? 1,
      // A retry that eventually completes is a success; stacktrace remains available as diagnostics.
      failedReason: state === 'completed' ? null : (job.failedReason ?? null),
      attemptErrors,
      result: this.toAdminJobResult(job.name, job.returnvalue),
      reference: reference
        ? {
            type: reference[0] as NonNullable<AdminJobDto['reference']>['type'],
            id: reference[1] as string,
          }
        : null,
    };
  }

  private toAdminJobResult(jobName: string, value: unknown): AdminJobResult | null {
    if (!value || typeof value !== 'object') return null;
    const result = value as Record<string, unknown>;
    if (
      jobName === 'fetch-source' &&
      result.outcome === 'skipped' &&
      result.reason === 'source_missing' &&
      typeof result.sourceId === 'string'
    ) {
      return {
        outcome: 'skipped',
        reason: 'source_missing',
        sourceId: result.sourceId,
      };
    }
    if (
      jobName === 'cleanup-technical-history' &&
      result.outcome === 'completed' &&
      (typeof result.cutoff === 'string' || result.cutoff instanceof Date) &&
      result.removed &&
      typeof result.removed === 'object'
    ) {
      const removed = result.removed as Record<string, unknown>;
      const counts = [
        removed.ingestionAttempts,
        removed.discoveryQuotaRecords,
        removed.discoveryRequests,
      ];
      if (counts.every((count) => Number.isInteger(count) && (count as number) >= 0)) {
        return {
          outcome: 'completed',
          cutoff: new Date(result.cutoff).toISOString(),
          removed: {
            ingestionAttempts: removed.ingestionAttempts as number,
            discoveryQuotaRecords: removed.discoveryQuotaRecords as number,
            discoveryRequests: removed.discoveryRequests as number,
          },
        };
      }
    }
    return null;
  }

  private queueEntries(): Array<[string, Queue]> {
    return [
      [QUEUE_FEED_FETCH, this.feedFetchQueue],
      [QUEUE_ARTICLE_ANALYSIS, this.articleAnalysisQueue],
      [QUEUE_DIGEST, this.digestQueue],
      [QUEUE_WEB_SOURCE_BROWSER_FETCH, this.webSourceBrowserFetchQueue],
      [QUEUE_TAXONOMY_SOURCE_DISCOVERY, this.taxonomySourceDiscoveryQueue],
    ];
  }
}
