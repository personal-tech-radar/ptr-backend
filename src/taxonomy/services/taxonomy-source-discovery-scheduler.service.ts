import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PreparedTaxonomyDiscoveryRetry, QueueService } from '../../queue/services/queue.service';
import {
  TaxonomySourceDiscoveryRequest,
  TaxonomySourceDiscoveryStatus,
} from '../entities/taxonomy-source-discovery-request.entity';
import { TechnologyInterest } from '../entities/technology-interest.entity';

export const TAXONOMY_DISCOVERY_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class TaxonomySourceDiscoverySchedulerService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly queueService: QueueService,
  ) {}

  // The taxonomy row serializes first-time requests as well as later scheduling decisions.
  async schedule(
    technologyInterestId: string,
    userId?: string,
    recoverOnly = false,
  ): Promise<boolean> {
    let preparedJobId: string | null = null;
    let created = false;
    let preparationError: unknown;
    try {
      await this.dataSource.transaction(async (manager) => {
        const taxonomy = await manager.findOne(TechnologyInterest, {
          where: { id: technologyInterestId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!taxonomy) return;

        let request = await manager.findOne(TaxonomySourceDiscoveryRequest, {
          where: { technologyInterestId },
          lock: { mode: 'pessimistic_write' },
        });
        if (
          recoverOnly &&
          (!request ||
            (request.status !== TaxonomySourceDiscoveryStatus.QUEUED &&
              !(
                request.status === TaxonomySourceDiscoveryStatus.FAILED && !request.lastScheduledAt
              )))
        )
          return;
        const now = new Date();
        if (request) {
          if (
            request.status === TaxonomySourceDiscoveryStatus.RUNNING ||
            (request.lastScheduledAt &&
              now.getTime() - request.lastScheduledAt.getTime() < TAXONOMY_DISCOVERY_COOLDOWN_MS)
          )
            return;
          if (
            request.status === TaxonomySourceDiscoveryStatus.QUEUED &&
            (await this.queueService.hasTaxonomySourceDiscoveryRetryJob(
              `taxonomy-${technologyInterestId}`,
            ))
          )
            return;
        }

        let prepared: PreparedTaxonomyDiscoveryRetry;
        try {
          prepared = await this.queueService.prepareTaxonomySourceDiscoveryRetry(
            technologyInterestId,
            userId,
          );
        } catch (error) {
          // Keep the selection's scheduling intent durable even when Redis cannot accept work.
          request ??= manager.create(TaxonomySourceDiscoveryRequest, { technologyInterestId });
          request.status = TaxonomySourceDiscoveryStatus.FAILED;
          request.lastScheduledAt = null;
          await manager.save(TaxonomySourceDiscoveryRequest, request);
          preparationError = error;
          return;
        }
        if (!prepared.created) return;
        preparedJobId = prepared.jobId;
        created = true;
        request ??= manager.create(TaxonomySourceDiscoveryRequest, { technologyInterestId });
        request.status = TaxonomySourceDiscoveryStatus.QUEUED;
        request.lastScheduledAt = now;
        request.completedAt = null;
        request.failedAt = null;
        request.lastError = null;
        await manager.save(TaxonomySourceDiscoveryRequest, request);
      });
    } catch (error) {
      if (created && preparedJobId) {
        await this.queueService.compensatePreparedTaxonomySourceDiscoveryRetry(preparedJobId);
      }
      throw error;
    }

    if (preparationError !== undefined) {
      throw preparationError instanceof Error
        ? preparationError
        : new Error('Taxonomy discovery enqueue failed');
    }
    if (!preparedJobId) return false;
    try {
      await this.queueService.activatePreparedTaxonomySourceDiscoveryRetry(preparedJobId);
    } catch (error) {
      if (!(await this.queueService.hasTaxonomySourceDiscoveryRetryJob(preparedJobId))) {
        await this.dataSource.transaction(async (manager) => {
          const request = await manager.findOne(TaxonomySourceDiscoveryRequest, {
            where: { technologyInterestId },
            lock: { mode: 'pessimistic_write' },
          });
          if (request?.status === TaxonomySourceDiscoveryStatus.QUEUED) {
            request.status = TaxonomySourceDiscoveryStatus.FAILED;
            request.lastScheduledAt = null;
            await manager.save(TaxonomySourceDiscoveryRequest, request);
          }
        });
      }
      throw error;
    }
    return true;
  }
}
