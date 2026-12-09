import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  TAXONOMY_DISCOVERY_COOLDOWN_MS,
  TaxonomySourceDiscoverySchedulerService,
} from './taxonomy-source-discovery-scheduler.service';

export const TAXONOMY_DISCOVERY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

interface DiscoverySweepRow {
  technologyInterestId: string;
  requestStatus: string | null;
  lastScheduledAt: Date | null;
  activeSourceCount: string;
}

// Requeues stale taxonomy discovery and zero-active-coverage gaps without duplicating jobs.
@Injectable()
export class TaxonomySourceDiscoverySweepService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly discoveryScheduler: TaxonomySourceDiscoverySchedulerService,
    private readonly metricsService: MetricsService,
  ) {}

  async run(now = new Date()): Promise<{ scheduled: number; skipped: number; failed: number }> {
    const rows = await this.dataSource.query<DiscoverySweepRow[]>(`
      SELECT taxonomy.id AS "technologyInterestId",
             request.status AS "requestStatus",
             request."lastScheduledAt" AS "lastScheduledAt",
             COUNT(source.id) FILTER (WHERE source.status = 'active' AND source.enabled = true) AS "activeSourceCount"
      FROM technology_interests taxonomy
      LEFT JOIN taxonomy_source_discovery_requests request
        ON request."technologyInterestId" = taxonomy.id
      LEFT JOIN source_coverages coverage
        ON coverage."technologyInterestId" = taxonomy.id
      LEFT JOIN sources source
        ON source.id = coverage."sourceId" AND source."deletedAt" IS NULL
      WHERE taxonomy."deletedAt" IS NULL
        AND EXISTS (
          SELECT 1
          FROM user_technology_interests selection
          INNER JOIN users selected_user
            ON selected_user.id = selection."userId"
           AND selected_user."deletedAt" IS NULL
          WHERE selection."technologyInterestId" = taxonomy.id
        )
      GROUP BY taxonomy.id, request.status, request."lastScheduledAt"
    `);

    let scheduled = 0;
    let skipped = 0;
    let failed = 0;
    for (const row of rows) {
      const activeSourceCount = Number(row.activeSourceCount ?? 0);
      const stale =
        !row.lastScheduledAt ||
        now.getTime() - new Date(row.lastScheduledAt).getTime() >= TAXONOMY_DISCOVERY_COOLDOWN_MS;
      const coverageGap = activeSourceCount === 0;
      if (!coverageGap && !stale) {
        skipped++;
        await this.metricsService.increment('source_discovery_diagnostics_total', {
          outcome: 'not_scheduled',
          reason: 'fresh_request',
        });
        continue;
      }

      try {
        const didSchedule = await this.discoveryScheduler.schedule(row.technologyInterestId);
        if (didSchedule) {
          scheduled++;
          await this.metricsService.increment('source_discovery_diagnostics_total', {
            outcome: 'scheduled',
            reason: coverageGap ? 'coverage_gap' : 'stale_request',
          });
        } else {
          skipped++;
          await this.metricsService.increment('source_discovery_diagnostics_total', {
            outcome: 'not_scheduled',
            reason: row.requestStatus === 'running' ? 'in_flight' : 'cooldown_or_duplicate',
          });
        }
      } catch (error) {
        failed++;
        await this.metricsService.increment('source_discovery_diagnostics_total', {
          outcome: 'schedule_failed',
          reason: error instanceof Error ? error.name : 'unknown_error',
        });
      }
    }
    return { scheduled, skipped, failed };
  }
}
