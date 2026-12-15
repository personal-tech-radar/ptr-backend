jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));

import { SanitizedProviderError } from '../../common/error/sanitized-provider.error';
import { BadRequestException } from '@nestjs/common';
import { TaxonomySourceDiscoveryStatus } from '../entities/taxonomy-source-discovery-request.entity';
import { TechnologyInterestKind } from '../entities/technology-interest.entity';
import { TaxonomySourceDiscoveryProcessor } from './taxonomy-source-discovery.processor';

describe('TaxonomySourceDiscoveryProcessor', () => {
  const request = {
    id: 'request-1',
    technologyInterestId: 'taxonomy-1',
    status: TaxonomySourceDiscoveryStatus.QUEUED,
    attemptCount: 0,
    retryCount: 0,
    lastAttemptAt: null,
    completedAt: null,
    failedAt: null,
    lastError: null,
  };
  const manager = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
  };
  const discoveryRepo = {
    manager: { transaction: jest.fn() },
    save: jest.fn(),
  };
  const taxonomyRepo = { findOne: jest.fn() };
  const proposalService = { propose: jest.fn() };
  const candidateService = {
    verifyAndPersist: jest.fn(),
    verify: jest.fn(),
    rejectProcessingFailure: jest.fn(),
  };
  const metrics = { observeQueueLag: jest.fn(), increment: jest.fn() };
  let processor: TaxonomySourceDiscoveryProcessor;

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(request, {
      status: TaxonomySourceDiscoveryStatus.QUEUED,
      attemptCount: 0,
      retryCount: 0,
      lastAttemptAt: null,
      completedAt: null,
      failedAt: null,
      lastError: null,
    });
    manager.findOne.mockResolvedValue(request);
    manager.create.mockReturnValue(request);
    manager.save.mockImplementation((_entity, value) => Promise.resolve(value));
    discoveryRepo.manager.transaction.mockImplementation(
      (work: (transactionManager: typeof manager) => Promise<unknown>) => work(manager),
    );
    discoveryRepo.save.mockImplementation((value) => Promise.resolve(value));
    taxonomyRepo.findOne.mockResolvedValue({
      id: 'taxonomy-1',
      name: 'OpenTelemetry',
      kind: TechnologyInterestKind.TECHNOLOGY,
    });
    proposalService.propose.mockResolvedValue([]);
    candidateService.verify.mockResolvedValue({ status: 'verified' });
    processor = new TaxonomySourceDiscoveryProcessor(
      discoveryRepo as never,
      taxonomyRepo as never,
      proposalService as never,
      candidateService as never,
      metrics as never,
    );
  });

  it('routes source-candidate jobs through the shared onboarding service', async () => {
    await processor.process({
      name: 'process-source-candidate',
      data: { candidateId: 'candidate' },
      timestamp: Date.now(),
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as never);
    expect(candidateService.verify).toHaveBeenCalledWith('candidate');
  });

  it('transitions one logical request through running to completed', async () => {
    await processor.process(thisJob(0));

    expect(manager.create).not.toHaveBeenCalled();
    expect(request.attemptCount).toBe(1);
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.COMPLETED);
    expect(request.completedAt).toBeInstanceOf(Date);
  });

  it('verifies taxonomy proposals without a legacy stream association', async () => {
    proposalService.propose.mockResolvedValue([
      {
        name: 'OpenTelemetry Blog',
        url: 'https://opentelemetry.io/blog/',
        expectedSourceType: 'web',
        reason: 'Official project publication',
      },
    ]);

    await processor.process(thisJob(0));

    expect(proposalService.propose).toHaveBeenCalledWith('OpenTelemetry', 'technology');
    expect(candidateService.verifyAndPersist).toHaveBeenCalledWith({
      url: 'https://opentelemetry.io/blog/',
      origin: 'technology',
      technologyInterestId: 'taxonomy-1',
      proposedName: 'OpenTelemetry Blog',
      expectedSourceType: 'web',
      relevanceReason: 'Official project publication',
    });
  });

  it('counts and skips deterministic proposal rejections without consuming the job retry', async () => {
    proposalService.propose.mockResolvedValue([
      { name: 'Rejected', url: 'https://example.com/', expectedSourceType: 'web' },
      { name: 'Accepted', url: 'https://example.com/blog/', expectedSourceType: 'web' },
    ]);
    candidateService.verifyAndPersist
      .mockRejectedValueOnce(new BadRequestException('homepage is not a publication'))
      .mockResolvedValueOnce({ status: 'verified' });

    await processor.process(thisJob(0));

    expect(candidateService.verifyAndPersist).toHaveBeenCalledTimes(2);
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.COMPLETED);
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'taxonomy_proposal_rejected',
    });
  });

  it('runs exactly one editorial-only follow-up round after zero verified editorial sources', async () => {
    proposalService.propose
      .mockResolvedValueOnce([
        { name: 'Rejected', url: 'https://example.com/first', expectedSourceType: 'web' },
      ])
      .mockResolvedValueOnce([
        { name: 'Follow-up', url: 'https://example.com/second', expectedSourceType: 'web' },
      ]);
    candidateService.verifyAndPersist
      .mockRejectedValueOnce(new BadRequestException('not an editorial listing'))
      .mockResolvedValueOnce({ role: 'editorial', status: 'verified' });

    await processor.process(thisJob(0));

    expect(proposalService.propose).toHaveBeenNthCalledWith(1, 'OpenTelemetry', 'technology');
    expect(proposalService.propose).toHaveBeenNthCalledWith(2, 'OpenTelemetry', 'technology', [
      { url: 'https://example.com/first', reason: 'not an editorial listing' },
    ], { followUp: true });
    expect(candidateService.verifyAndPersist).toHaveBeenCalledTimes(2);
  });

  it('forces one follow-up when the first round has no editorial result and no rejections', async () => {
    proposalService.propose
      .mockResolvedValueOnce([
        { name: 'Operational', url: 'https://example.com/release', expectedSourceType: 'web', role: 'operational' },
      ])
      .mockResolvedValueOnce([]);
    candidateService.verifyAndPersist.mockResolvedValue({ role: 'operational', status: 'verified' });

    await processor.process(thisJob(0));

    expect(proposalService.propose).toHaveBeenNthCalledWith(
      2,
      'OpenTelemetry',
      'technology',
      [],
      { followUp: true },
    );
  });

  it('does not retry the proposal round after editorial coverage is verified', async () => {
    proposalService.propose.mockResolvedValue([
      { name: 'Editorial', url: 'https://example.com/editorial', expectedSourceType: 'web' },
    ]);
    candidateService.verifyAndPersist.mockResolvedValue({ role: 'editorial', status: 'verified' });

    await processor.process(thisJob(0));

    expect(proposalService.propose).toHaveBeenCalledTimes(1);
  });

  it('rethrows non-deterministic proposal failures so BullMQ can retry them', async () => {
    proposalService.propose.mockResolvedValue([
      { name: 'Unavailable', url: 'https://example.com/blog/', expectedSourceType: 'web' },
    ]);
    candidateService.verifyAndPersist.mockRejectedValue(new Error('network unavailable'));

    await expect(processor.process(thisJob(0))).rejects.toThrow('network unavailable');
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.QUEUED);
    expect(request.retryCount).toBe(1);
  });

  it('reuses the same request across retries and marks only the exhausted attempt failed', async () => {
    proposalService.propose.mockRejectedValue(
      new SanitizedProviderError({
        provider: 'openai',
        status: 503,
        requestType: 'taxonomy-source-proposal',
        retryable: true,
      }),
    );

    await expect(processor.process(thisJob(0))).rejects.toThrow('provider=openai');
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.QUEUED);
    expect(request.retryCount).toBe(1);
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'taxonomy_discovery_retry',
    });
    await expect(processor.process(thisJob(2))).rejects.toThrow('provider=openai');

    expect(request.attemptCount).toBe(2);
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.FAILED);
    expect(request.failedAt).toBeInstanceOf(Date);
    expect(request.lastError).toContain('taxonomy=taxonomy-1');
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'taxonomy_discovery_failed',
    });
    expect(manager.create).not.toHaveBeenCalled();
  });

  it('throws only sanitized provider context to BullMQ', async () => {
    proposalService.propose.mockRejectedValue(
      Object.assign(new Error('Incorrect API key sk-old-secret-fragment'), { status: 401 }),
    );

    await processor.process(thisJob(2)).catch((error: Error) => {
      expect(error.message).not.toContain('sk-old-secret-fragment');
      expect(error.stack).not.toContain('sk-old-secret-fragment');
    });
    expect(request.lastError).not.toContain('sk-old-secret-fragment');
  });
});

function thisJob(attemptsMade: number) {
  return {
    name: 'discover-taxonomy-sources',
    data: { technologyInterestId: 'taxonomy-1', userId: 'user-1' },
    timestamp: Date.now(),
    attemptsMade,
    opts: { attempts: 3 },
  } as never;
}
