import { BadRequestException } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Job } from 'bullmq';
import { Repository } from 'typeorm';
import { LoggingService } from '../../common/logging/logging.service';
import {
  QUEUE_TAXONOMY_SOURCE_DISCOVERY,
  TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY,
} from '../../queue/services/queue.service';
import {
  TaxonomySourceDiscoveryRequest,
  TaxonomySourceDiscoveryStatus,
} from '../entities/taxonomy-source-discovery-request.entity';
import { TechnologyInterest, TechnologyInterestKind } from '../entities/technology-interest.entity';
import { SourceCandidatesService } from '../../sources/services/source-candidates.service';
import {
  RejectedTaxonomySourceProposal,
  TaxonomySourceProposal,
} from '../../sources/services/taxonomy-source-proposal.service';
import { TaxonomySourceProposalService } from '../../sources/services/taxonomy-source-proposal.service';
import { SourceDiscoveryOrigin } from '../../sources/entities/source-candidate.entity';
import { SourceDirection, SourceRole } from '../../sources/entities/source.entity';
import { MetricsService } from '../../common/metrics/metrics.service';
import { SanitizedProviderError } from '../../common/error/sanitized-provider.error';
import { sanitizeLogText } from '../../common/logging/logging.service';

interface DiscoveryRound {
  proposedCount: number;
  rejectedCount: number;
  verifiedEditorialCount: number;
  verifiedOperationalCount: number;
  rejectedProposals: RejectedTaxonomySourceProposal[];
  seenUrls: Set<string>;
}

// Proposes sources with the LLM and delegates deterministic verification to the shared coordinator.
@Processor(QUEUE_TAXONOMY_SOURCE_DISCOVERY, {
  concurrency: TAXONOMY_SOURCE_DISCOVERY_QUEUE_CONCURRENCY,
})
export class TaxonomySourceDiscoveryProcessor extends WorkerHost {
  private readonly logger = new LoggingService(TaxonomySourceDiscoveryProcessor.name);

  constructor(
    @InjectRepository(TaxonomySourceDiscoveryRequest)
    private readonly discoveryRequestRepo: Repository<TaxonomySourceDiscoveryRequest>,
    @InjectRepository(TechnologyInterest)
    private readonly taxonomyRepo: Repository<TechnologyInterest>,
    private readonly proposalService: TaxonomySourceProposalService,
    private readonly candidateService: SourceCandidatesService,
    private readonly metricsService: MetricsService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    await this.metricsService.observeQueueLag(
      QUEUE_TAXONOMY_SOURCE_DISCOVERY,
      Math.max(0, Date.now() - job.timestamp),
    );

    if (job.name === 'process-source-candidate') {
      const { candidateId } = job.data as { candidateId: string };
      try {
        await this.candidateService.verify(candidateId);
      } catch (error) {
        if (!this.isFinalAttempt(job)) throw error;
        await this.candidateService.rejectProcessingFailure(candidateId, error);
      }
      return;
    }

    if (job.name !== 'discover-taxonomy-sources') {
      this.logger.warn(`Unknown job name: ${job.name}`);
      return;
    }

    const { technologyInterestId } = job.data as { technologyInterestId: string };
    const taxonomy = await this.taxonomyRepo.findOne({ where: { id: technologyInterestId } });
    if (!taxonomy) return;

    const request = await this.markRunning(technologyInterestId);
    try {
      await this.metricsService.increment('discovery_jobs_total', { kind: taxonomy.kind });

      const firstRound = await this.verifyProposals(
        taxonomy,
        await this.proposalService.propose(taxonomy.name, taxonomy.kind),
      );
      let total = firstRound;
      if (firstRound.verifiedEditorialCount === 0) {
        const secondRound = await this.verifyProposals(
          taxonomy,
          await this.proposalService.propose(
            taxonomy.name,
            taxonomy.kind,
            firstRound.rejectedProposals,
            { followUp: true },
          ),
          firstRound.seenUrls,
        );
        total = this.combineRounds(firstRound, secondRound);
      }

      request.status = TaxonomySourceDiscoveryStatus.COMPLETED;
      request.completedAt = new Date();
      request.failedAt = null;
      request.lastError = null;
      await this.discoveryRequestRepo.save(request);
      await this.metricsService.increment('source_discovery_diagnostics_total', {
        outcome: 'taxonomy_discovery_completed',
      });
      await this.metricsService.increment('source_discovery_diagnostics_total', {
        outcome: 'taxonomy_discovery_coverage',
        proposed: String(total.proposedCount),
        rejected: String(total.rejectedCount),
        verifiedEditorial: String(total.verifiedEditorialCount),
        verifiedOperational: String(total.verifiedOperationalCount),
      });

      this.logger.info('Taxonomy source discovery completed', {
        technologyInterestId,
        requestId: request.id,
        proposedCount: total.proposedCount,
        rejectedCount: total.rejectedCount,
        verifiedEditorialCount: total.verifiedEditorialCount,
        verifiedOperationalCount: total.verifiedOperationalCount,
        ...(total.verifiedEditorialCount === 0 ? { editorialCoverage: 'zero' } : {}),
      });
    } catch (error) {
      const safeError = this.safeWorkerError(error, technologyInterestId);
      request.status = this.isFinalAttempt(job)
        ? TaxonomySourceDiscoveryStatus.FAILED
        : TaxonomySourceDiscoveryStatus.QUEUED;
      if (!this.isFinalAttempt(job)) request.retryCount = (request.retryCount ?? 0) + 1;
      request.failedAt = this.isFinalAttempt(job) ? new Date() : null;
      request.lastError = safeError.message;
      await this.discoveryRequestRepo.save(request);
      await this.metricsService.increment('source_discovery_diagnostics_total', {
        outcome: this.isFinalAttempt(job)
          ? 'taxonomy_discovery_failed'
          : 'taxonomy_discovery_retry',
      });
      throw safeError;
    }
  }

  private async verifyProposals(
    taxonomy: TechnologyInterest,
    proposals: TaxonomySourceProposal[],
    alreadySeenUrls = new Set<string>(),
  ): Promise<DiscoveryRound> {
    const round: DiscoveryRound = {
      proposedCount: 0,
      rejectedCount: 0,
      verifiedEditorialCount: 0,
      verifiedOperationalCount: 0,
      rejectedProposals: [],
      seenUrls: new Set(alreadySeenUrls),
    };
    for (const proposal of proposals) {
      round.proposedCount += 1;
      const key = proposal.url.trim().replace(/\/$/, '').toLowerCase();
      if (round.seenUrls.has(key)) {
        round.rejectedCount += 1;
        round.rejectedProposals.push({ url: proposal.url, reason: 'duplicate proposal' });
        continue;
      }
      round.seenUrls.add(key);
      let verified: Awaited<ReturnType<SourceCandidatesService['verifyAndPersist']>>;
      try {
        verified = await this.candidateService.verifyAndPersist({
          url: proposal.url,
          origin:
            taxonomy.kind === TechnologyInterestKind.TECHNOLOGY
              ? SourceDiscoveryOrigin.TECHNOLOGY
              : SourceDiscoveryOrigin.INTEREST,
          technologyInterestId: taxonomy.id,
          proposedName: proposal.name,
          expectedSourceType: proposal.expectedSourceType,
          ...(proposal.role ? { role: proposal.role } : {}),
          ...(proposal.role === SourceRole.SPECIALIST || proposal.role === SourceRole.OPERATIONAL
            ? { preferredDirection: SourceDirection.PROTECT }
            : {}),
          relevanceReason: proposal.reason,
        });
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        round.rejectedCount += 1;
        round.rejectedProposals.push({
          url: proposal.url,
          reason: sanitizeLogText(error instanceof Error ? error.message : String(error)),
        });
        await this.metricsService.increment('source_discovery_diagnostics_total', {
          outcome: 'taxonomy_proposal_rejected',
        });
        this.logger.warn('Taxonomy source proposal rejected during verification', {
          technologyInterestId: taxonomy.id,
          url: proposal.url,
          error: sanitizeLogText(error instanceof Error ? error.message : String(error)),
        });
        continue;
      }
      const role = verified?.role ?? proposal.role ?? SourceRole.EDITORIAL;
      if (role === SourceRole.OPERATIONAL) round.verifiedOperationalCount += 1;
      else if (role === SourceRole.EDITORIAL) round.verifiedEditorialCount += 1;
    }
    return round;
  }

  private combineRounds(first: DiscoveryRound, second: DiscoveryRound): DiscoveryRound {
    return {
      proposedCount: first.proposedCount + second.proposedCount,
      rejectedCount: first.rejectedCount + second.rejectedCount,
      verifiedEditorialCount: first.verifiedEditorialCount + second.verifiedEditorialCount,
      verifiedOperationalCount: first.verifiedOperationalCount + second.verifiedOperationalCount,
      rejectedProposals: [...first.rejectedProposals, ...second.rejectedProposals],
      seenUrls: second.seenUrls,
    };
  }

  private async markRunning(technologyInterestId: string): Promise<TaxonomySourceDiscoveryRequest> {
    return this.discoveryRequestRepo.manager.transaction(async (manager) => {
      let request = await manager.findOne(TaxonomySourceDiscoveryRequest, {
        where: { technologyInterestId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!request) {
        request = manager.create(TaxonomySourceDiscoveryRequest, { technologyInterestId });
      }
      request.status = TaxonomySourceDiscoveryStatus.RUNNING;
      request.attemptCount = (request.attemptCount ?? 0) + 1;
      request.lastAttemptAt = new Date();
      return manager.save(TaxonomySourceDiscoveryRequest, request);
    });
  }

  private safeWorkerError(error: unknown, taxonomyId: string): Error {
    if (error instanceof SanitizedProviderError) {
      return new SanitizedProviderError({ ...error.context, taxonomyId });
    }
    if (error instanceof Error) {
      const safe = new Error(sanitizeLogText(error.message));
      safe.name = error.name;
      return safe;
    }
    return new Error('Taxonomy source discovery failed');
  }

  private isFinalAttempt(job: Job): boolean {
    return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  }
}
