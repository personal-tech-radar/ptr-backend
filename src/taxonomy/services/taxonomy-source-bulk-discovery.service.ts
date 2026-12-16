import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import {
  AdminBulkEnqueueDetail,
  AdminBulkEnqueueResponseDto,
  AdminBulkSelection,
} from '../../common/dto/admin-bulk-enqueue.dto';
import { AdminBulkDiscoveryDto } from '../dto/admin-bulk-discovery.dto';
import { TechnologyInterest } from '../entities/technology-interest.entity';
import { TaxonomySourceDiscoveryRetryService } from './taxonomy-source-discovery-retry.service';

@Injectable()
export class TaxonomySourceBulkDiscoveryService {
  constructor(
    @InjectRepository(TechnologyInterest)
    private readonly taxonomyRepo: Repository<TechnologyInterest>,
    private readonly discoveryRetryService: TaxonomySourceDiscoveryRetryService,
  ) {}

  async enqueue(dto: AdminBulkDiscoveryDto): Promise<AdminBulkEnqueueResponseDto> {
    if (dto.selection === AdminBulkSelection.ALL && dto.ids !== undefined) {
      throw new BadRequestException('ids is only allowed when selection is selected');
    }
    const details: AdminBulkEnqueueDetail[] = [];
    let matched = 0;
    let accepted = 0;
    let alreadyQueued = 0;
    let skipped = 0;
    let failed = 0;
    const startedAt = new Date();
    const addDetail = (detail: AdminBulkEnqueueDetail) => {
      if (details.length < 100) details.push(detail);
    };
    const process = async (taxonomy: TechnologyInterest) => {
      matched++;
      try {
        const result = await this.discoveryRetryService.retry(taxonomy.id);
        if (result.created) accepted++;
        else {
          alreadyQueued++;
          addDetail({ id: taxonomy.id, outcome: 'skipped', reason: 'already_queued' });
        }
      } catch {
        failed++;
        addDetail({ id: taxonomy.id, outcome: 'failed', reason: 'enqueue_failed' });
      }
    };
    const base = {
      deletedAt: IsNull(),
      mergedIntoId: IsNull(),
      createdAt: LessThanOrEqual(startedAt),
    };
    if (dto.selection === AdminBulkSelection.SELECTED) {
      const ids = [...new Set(dto.ids ?? [])];
      const rows = await this.taxonomyRepo.find({ where: { ...base, id: In(ids) } });
      const found = new Set(rows.map((row) => row.id));
      for (const id of ids) {
        if (!found.has(id)) {
          skipped++;
          addDetail({ id, outcome: 'skipped', reason: 'not_found_or_ineligible' });
        }
      }
      await this.runBounded(rows, process);
    } else {
      let cursor: string | undefined;
      while (true) {
        const rows = await this.taxonomyRepo.find({
          where: { ...base, id: cursor ? MoreThan(cursor) : undefined },
          order: { id: 'ASC' },
          take: 100,
        });
        if (!rows.length) break;
        await this.runBounded(rows, process);
        cursor = rows[rows.length - 1].id;
        if (rows.length < 100) break;
      }
    }
    return {
      selection: dto.selection,
      matched,
      accepted,
      alreadyQueued,
      skipped,
      failed,
      details,
      detailsTruncated: skipped + failed + alreadyQueued > details.length,
    };
  }

  private async runBounded(
    rows: TechnologyInterest[],
    worker: (row: TechnologyInterest) => Promise<void>,
  ): Promise<void> {
    const concurrency = 10;
    for (let index = 0; index < rows.length; index += concurrency) {
      await Promise.all(rows.slice(index, index + concurrency).map(worker));
    }
  }
}
