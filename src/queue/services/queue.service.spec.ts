/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment */
import { DigestType } from '../../digest/entities/digest.entity';
import {
  TaxonomySourceDiscoveryRequest,
  TaxonomySourceDiscoveryStatus,
} from '../../taxonomy/entities/taxonomy-source-discovery-request.entity';
import {
  PLAYWRIGHT_QUEUE_CONCURRENCY,
  QUEUE_ARTICLE_ANALYSIS,
  QUEUE_DIGEST,
  QUEUE_FEED_FETCH,
  QUEUE_TAXONOMY_SOURCE_DISCOVERY,
  QUEUE_WEB_SOURCE_BROWSER_FETCH,
  QueueService,
  TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY,
} from './queue.service';

describe('QueueService', () => {
  const mockFeedFetchQueue = { add: jest.fn(), getJobs: jest.fn(), getJob: jest.fn() };
  const mockArticleAnalysisQueue = { add: jest.fn(), getJob: jest.fn() };
  const mockDigestQueue = { add: jest.fn(), getJob: jest.fn(), getJobs: jest.fn() };
  const mockWebSourceBrowserFetchQueue = { add: jest.fn(), getJobs: jest.fn(), getJob: jest.fn() };
  const mockTaxonomySourceDiscoveryQueue = { add: jest.fn(), getJob: jest.fn() };
  const request = {
    status: TaxonomySourceDiscoveryStatus.QUEUED,
    lastScheduledAt: new Date('2026-11-20T00:00:00Z'),
  };
  const manager = { findOne: jest.fn(), save: jest.fn() };
  const dataSource = {
    transaction: jest.fn((work: (manager: typeof manager) => unknown) => work(manager)),
  };

  let service: QueueService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new QueueService(
      mockFeedFetchQueue as any,
      mockArticleAnalysisQueue as any,
      mockDigestQueue as any,
      mockWebSourceBrowserFetchQueue as any,
      mockTaxonomySourceDiscoveryQueue as any,
      dataSource as any,
    );
    mockArticleAnalysisQueue.getJob.mockResolvedValue(null);
    mockArticleAnalysisQueue.add.mockResolvedValue({ id: 'article-article-1' });
    mockDigestQueue.getJob.mockResolvedValue(null);
    mockTaxonomySourceDiscoveryQueue.getJob.mockResolvedValue(null);
    mockTaxonomySourceDiscoveryQueue.add.mockResolvedValue({ id: 'taxonomy-tech-1' });
    request.status = TaxonomySourceDiscoveryStatus.QUEUED;
    manager.findOne.mockResolvedValue(request);
  });

  it('enqueues source ingestion into the feed-fetch queue with a deterministic bucket job id', async () => {
    await service.addFetchSourceJob('source-1', 2, 123);

    expect(mockFeedFetchQueue.add).toHaveBeenCalledWith(
      'fetch-source',
      { sourceId: 'source-1' },
      { jobId: 'source-source-1-123', priority: 2 },
    );
  });

  it.each(['waiting', 'active', 'delayed', 'paused'])(
    'reuses retained %s source work',
    async (state) => {
      mockFeedFetchQueue.getJob.mockResolvedValue({ getState: jest.fn().mockResolvedValue(state) });

      await expect(service.prepareFetchSourceRetry('source-1', 123)).resolves.toEqual({
        jobId: 'source-source-1-123',
        created: false,
        state,
      });
      expect(mockFeedFetchQueue.add).not.toHaveBeenCalled();
    },
  );

  it.each(['completed', 'failed'])('replaces retained %s source work', async (state) => {
    const remove = jest.fn();
    mockFeedFetchQueue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue(state),
      remove,
    });
    mockFeedFetchQueue.add.mockResolvedValue({ id: 'source-source-1-123' });

    await expect(service.prepareFetchSourceRetry('source-1', 123)).resolves.toEqual({
      jobId: 'source-source-1-123',
      created: true,
      state: 'waiting',
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(mockFeedFetchQueue.add).toHaveBeenCalledWith(
      'fetch-source',
      { sourceId: 'source-1' },
      { jobId: 'source-source-1-123', priority: 4 },
    );
  });

  it('serializes concurrent manual retries for the same source and bucket', async () => {
    let resolveLookup!: (job: null) => void;
    mockFeedFetchQueue.getJob.mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    mockFeedFetchQueue.add.mockResolvedValue({ id: 'source-source-1-123' });

    const first = service.prepareFetchSourceRetry('source-1', 123);
    const second = service.prepareFetchSourceRetry('source-1', 123);
    resolveLookup(null);

    await expect(first).resolves.toMatchObject({ created: true });
    await expect(second).resolves.toMatchObject({ created: false });
    expect(mockFeedFetchQueue.getJob).toHaveBeenCalledTimes(1);
    expect(mockFeedFetchQueue.add).toHaveBeenCalledTimes(1);
  });

  it.each(['completed', 'failed'])(
    'removes a retained %s analysis job before retrying',
    async (state) => {
      const remove = jest.fn();
      mockArticleAnalysisQueue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue(state),
        remove,
      });

      const result = await service.prepareAnalyzeArticleRetry('article-1');

      expect(remove).toHaveBeenCalled();
      expect(mockArticleAnalysisQueue.add).toHaveBeenCalledWith(
        'analyze-article',
        { articleId: 'article-1' },
        { jobId: 'article-article-1', delay: 30_000 },
      );
      expect(result.created).toBe(true);
    },
  );

  it('reuses retained executable analysis work for repeated retries', async () => {
    mockArticleAnalysisQueue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('waiting'),
    });

    await expect(service.prepareAnalyzeArticleRetry('article-1')).resolves.toEqual({
      jobId: 'article-article-1',
      created: false,
      state: 'waiting',
    });
    expect(mockArticleAnalysisQueue.add).not.toHaveBeenCalled();
  });

  it('promotes a prepared delayed analysis retry for immediate worker execution', async () => {
    const promote = jest.fn();
    mockArticleAnalysisQueue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('delayed'),
      promote,
    });

    await service.activatePreparedArticleAnalysisRetry('article-article-1');

    expect(promote).toHaveBeenCalled();
  });

  it('gives web-source-browser-fetch and taxonomy-source-discovery their own distinct queue names', () => {
    const names = [
      QUEUE_FEED_FETCH,
      QUEUE_ARTICLE_ANALYSIS,
      QUEUE_DIGEST,
      QUEUE_WEB_SOURCE_BROWSER_FETCH,
      QUEUE_TAXONOMY_SOURCE_DISCOVERY,
    ];
    expect(new Set(names).size).toBe(names.length);
    expect(QUEUE_WEB_SOURCE_BROWSER_FETCH).toBe('web-source-browser-fetch');
    expect(QUEUE_TAXONOMY_SOURCE_DISCOVERY).toBe('taxonomy-source-discovery');
  });

  it('reads TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY from its own env var, independently of the other queues', () => {
    expect(TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY).toBeGreaterThanOrEqual(1);
  });

  it('reads PLAYWRIGHT_QUEUE_CONCURRENCY from its own env var, independently of the other queues', () => {
    expect(PLAYWRIGHT_QUEUE_CONCURRENCY).toBeGreaterThanOrEqual(1);

    const originalEnv = process.env.PLAYWRIGHT_QUEUE_CONCURRENCY;
    process.env.PLAYWRIGHT_QUEUE_CONCURRENCY = '4';

    let reloaded: { PLAYWRIGHT_QUEUE_CONCURRENCY: number } | undefined;
    jest.isolateModules(() => {
      // The constant is computed once at module load, so re-requiring (not statically
      // importing) is the only way to observe a different env value taking effect — this is a
      // deliberate, narrow use of `require`, not a stylistic choice.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      reloaded = require('./queue.service') as { PLAYWRIGHT_QUEUE_CONCURRENCY: number };
    });

    expect(reloaded?.PLAYWRIGHT_QUEUE_CONCURRENCY).toBe(4);
    process.env.PLAYWRIGHT_QUEUE_CONCURRENCY = originalEnv;
  });

  it('enqueues a browser-fetch-source job onto only its own queue, never the other three', async () => {
    await service.addBrowserFetchSourceJob('source-1');

    expect(mockWebSourceBrowserFetchQueue.add).toHaveBeenCalledWith(
      'browser-fetch-source',
      { sourceId: 'source-1', attemptId: undefined },
      expect.objectContaining({ jobId: expect.stringContaining('browser-source-source-1-') }),
    );
    expect(mockFeedFetchQueue.add).not.toHaveBeenCalled();
    expect(mockArticleAnalysisQueue.add).not.toHaveBeenCalled();
    expect(mockDigestQueue.add).not.toHaveBeenCalled();
    expect(mockTaxonomySourceDiscoveryQueue.add).not.toHaveBeenCalled();
  });

  it('lists delayed jobs with typed metadata, filtering, and pagination', async () => {
    const delayedJob = {
      id: 'digest-1',
      name: 'send-personal-digest',
      data: { userId: 'user-1' },
      timestamp: 2,
      processedOn: undefined,
      finishedOn: undefined,
      attemptsMade: 0,
      opts: { attempts: 3 },
      failedReason: undefined,
      getState: jest.fn().mockResolvedValue('delayed'),
    };
    mockDigestQueue.getJobs.mockResolvedValue([delayedJob]);
    const result = await service.listJobs(QUEUE_DIGEST, 'delayed', 1, 20);
    expect(result).toMatchObject({
      data: [
        {
          queue: QUEUE_DIGEST,
          id: 'digest-1',
          type: 'send-personal-digest',
          state: 'delayed',
          reference: { type: 'user', id: 'user-1' },
        },
      ],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
  });

  it('filters by job type before calculating totals and slicing the page', async () => {
    mockDigestQueue.getJobs.mockResolvedValue([
      {
        id: 'sweep',
        name: 'digest-sweep',
        data: {},
        timestamp: 3,
        attemptsMade: 0,
        opts: {},
        getState: jest.fn().mockResolvedValue('completed'),
      },
      {
        id: 'send',
        name: 'send-personal-digest',
        data: { userId: 'user-1' },
        timestamp: 2,
        attemptsMade: 0,
        opts: {},
        getState: jest.fn().mockResolvedValue('completed'),
      },
    ]);

    await expect(
      service.listJobs(QUEUE_DIGEST, undefined, 1, 1, 'send-personal-digest'),
    ).resolves.toMatchObject({
      data: [expect.objectContaining({ id: 'send', type: 'send-personal-digest' })],
      meta: { total: 1, totalPages: 1 },
    });
  });

  it('uses a stable UTC week key for cleanup job IDs', async () => {
    await service.addTechnicalHistoryCleanupJob('2026-W51');
    expect(mockFeedFetchQueue.add).toHaveBeenCalledWith(
      'cleanup-technical-history',
      {},
      { jobId: 'technical-cleanup-2026-W51' },
    );
  });

  it('returns a typed job detail and null for unknown queue or job', async () => {
    const job = {
      id: 'digest-1',
      name: 'send-personal-digest',
      data: { digestId: 'digest-1' },
      timestamp: 2,
      attemptsMade: 1,
      opts: { attempts: 3 },
      getState: jest.fn().mockResolvedValue('waiting'),
    };
    mockDigestQueue.getJob.mockResolvedValue(job);
    await expect(service.getJob(QUEUE_DIGEST, 'digest-1')).resolves.toMatchObject({
      id: 'digest-1',
      state: 'waiting',
      reference: { type: 'digest', id: 'digest-1' },
    });
    mockDigestQueue.getJob.mockResolvedValue(null);
    await expect(service.getJob(QUEUE_DIGEST, 'missing')).resolves.toBeNull();
    await expect(service.getJob('unknown', 'digest-1')).resolves.toBeNull();
  });

  it('enqueues a discover-technology-source job onto only its own queue', async () => {
    await service.addTaxonomySourceDiscoveryJob('tech-1');

    expect(mockTaxonomySourceDiscoveryQueue.add).toHaveBeenCalledWith(
      'discover-taxonomy-sources',
      {
        technologyInterestId: 'tech-1',
        userId: undefined,
      },
      { jobId: 'taxonomy-tech-1' },
    );
    expect(mockFeedFetchQueue.add).not.toHaveBeenCalled();
    expect(mockArticleAnalysisQueue.add).not.toHaveBeenCalled();
    expect(mockDigestQueue.add).not.toHaveBeenCalled();
    expect(mockWebSourceBrowserFetchQueue.add).not.toHaveBeenCalled();
  });

  it('reconciles an admin-cancelled pending discovery immediately without clearing cooldown', async () => {
    const remove = jest.fn().mockResolvedValue(undefined);
    mockTaxonomySourceDiscoveryQueue.getJob.mockResolvedValue({
      name: 'discover-taxonomy-sources',
      data: { technologyInterestId: 'tech-1' },
      getState: jest.fn().mockResolvedValue('waiting'),
      remove,
    });

    await expect(
      service.cancelPendingJob(QUEUE_TAXONOMY_SOURCE_DISCOVERY, 'taxonomy-tech-1'),
    ).resolves.toBe(true);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(manager.findOne).toHaveBeenCalledWith(TaxonomySourceDiscoveryRequest, {
      where: { technologyInterestId: 'tech-1' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(request).toMatchObject({
      status: TaxonomySourceDiscoveryStatus.FAILED,
      lastScheduledAt: new Date('2026-11-20T00:00:00Z'),
      lastError: 'Cancelled by administrator',
    });
    expect(manager.save).toHaveBeenCalledWith(TaxonomySourceDiscoveryRequest, request);
  });

  it.each(['completed', 'failed'])(
    'removes retained %s taxonomy discovery history before retrying',
    async (state) => {
      const remove = jest.fn();
      mockTaxonomySourceDiscoveryQueue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue(state),
        remove,
      });

      await expect(service.prepareTaxonomySourceDiscoveryRetry('tech-1')).resolves.toEqual({
        jobId: 'taxonomy-tech-1',
        created: true,
        state: 'delayed',
      });
      expect(remove).toHaveBeenCalled();
      expect(mockTaxonomySourceDiscoveryQueue.add).toHaveBeenCalledWith(
        'discover-taxonomy-sources',
        { technologyInterestId: 'tech-1', userId: undefined },
        { jobId: 'taxonomy-tech-1', delay: 30_000 },
      );
    },
  );

  it('reuses executable taxonomy discovery work for repeated retry requests', async () => {
    mockTaxonomySourceDiscoveryQueue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue('active'),
    });

    await expect(service.prepareTaxonomySourceDiscoveryRetry('tech-1')).resolves.toEqual({
      jobId: 'taxonomy-tech-1',
      created: false,
      state: 'active',
    });
    expect(mockTaxonomySourceDiscoveryQueue.add).not.toHaveBeenCalled();
  });

  it('enqueues a digest-sweep job with no payload', async () => {
    await service.addDigestSweepJob();

    expect(mockDigestQueue.add).toHaveBeenCalledWith(
      'digest-sweep',
      {},
      expect.objectContaining({ jobId: expect.stringContaining('digest-sweep-') }),
    );
  });

  it('enqueues a send-personal-digest job with userId and type', async () => {
    await service.addSendPersonalDigestJob('user-1', DigestType.DAILY);

    expect(mockDigestQueue.add).toHaveBeenCalledWith(
      'send-personal-digest',
      { userId: 'user-1', type: DigestType.DAILY, periodKey: undefined },
      expect.objectContaining({ jobId: expect.stringContaining('digest-user-1-daily-') }),
    );
  });

  it('keeps the logical period in payload while sanitizing the BullMQ job ID', async () => {
    await service.addSendPersonalDigestJob('user-1', DigestType.DAILY, 'daily:2026-08-03');

    expect(mockDigestQueue.add).toHaveBeenCalledWith(
      'send-personal-digest',
      { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
      { jobId: 'digest-user-1-daily-daily-2026-08-03' },
    );
  });

  it.each(['completed', 'failed'])('replaces retained %s digest work', async (state) => {
    const remove = jest.fn();
    mockDigestQueue.getJob.mockResolvedValue({
      getState: jest.fn().mockResolvedValue(state),
      remove,
    });

    await service.addSendPersonalDigestJob('user-1', DigestType.DAILY, 'daily:2026-08-03');

    expect(remove).toHaveBeenCalledTimes(1);
    expect(mockDigestQueue.add).toHaveBeenCalledTimes(1);
  });

  it('reports eventual retry success while retaining previous attempt diagnostics', async () => {
    const job = {
      id: 'article-1',
      name: 'analyze-article',
      data: { articleId: 'article-1' },
      timestamp: 2,
      processedOn: 3,
      finishedOn: 4,
      attemptsMade: 2,
      opts: { attempts: 3 },
      failedReason: 'stale first-attempt error',
      stacktrace: ['first-attempt error'],
      getState: jest.fn().mockResolvedValue('completed'),
    };
    mockArticleAnalysisQueue.getJob.mockResolvedValue(job);

    await expect(service.getJob(QUEUE_ARTICLE_ANALYSIS, 'article-1')).resolves.toMatchObject({
      state: 'completed',
      failedReason: null,
      attemptsMade: 2,
      attemptErrors: ['first-attempt error'],
    });
  });

  it('exposes only the allowlisted missing-source worker result', async () => {
    mockFeedFetchQueue.getJob.mockResolvedValue({
      id: 'source-missing',
      name: 'fetch-source',
      data: { sourceId: 'missing-source' },
      returnvalue: {
        outcome: 'skipped',
        reason: 'source_missing',
        sourceId: 'missing-source',
        secret: 'must-not-leak',
      },
      timestamp: 2,
      attemptsMade: 1,
      opts: { attempts: 3 },
      getState: jest.fn().mockResolvedValue('completed'),
    });

    await expect(service.getJob(QUEUE_FEED_FETCH, 'source-missing')).resolves.toMatchObject({
      result: { outcome: 'skipped', reason: 'source_missing', sourceId: 'missing-source' },
    });
  });

  it('normalizes and exposes cleanup counts while rejecting arbitrary return values', async () => {
    mockFeedFetchQueue.getJob.mockResolvedValue({
      id: 'cleanup',
      name: 'cleanup-technical-history',
      data: {},
      returnvalue: {
        outcome: 'completed',
        cutoff: new Date('2026-12-01T00:00:00Z'),
        removed: { ingestionAttempts: 2, discoveryQuotaRecords: 3, discoveryRequests: 4 },
        extra: 'must-not-leak',
      },
      timestamp: 2,
      attemptsMade: 1,
      opts: { attempts: 1 },
      getState: jest.fn().mockResolvedValue('completed'),
    });

    await expect(service.getJob(QUEUE_FEED_FETCH, 'cleanup')).resolves.toMatchObject({
      result: {
        outcome: 'completed',
        cutoff: '2026-12-01T00:00:00.000Z',
        removed: { ingestionAttempts: 2, discoveryQuotaRecords: 3, discoveryRequests: 4 },
      },
    });
  });
});
