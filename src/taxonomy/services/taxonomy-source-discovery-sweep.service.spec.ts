import { TaxonomySourceDiscoverySweepService } from './taxonomy-source-discovery-sweep.service';

describe('TaxonomySourceDiscoverySweepService', () => {
  const dataSource = { query: jest.fn() };
  const discoveryScheduler = { schedule: jest.fn() };
  const metrics = { increment: jest.fn().mockResolvedValue(undefined) };
  let service: TaxonomySourceDiscoverySweepService;

  beforeEach(() => {
    jest.resetAllMocks();
    metrics.increment.mockResolvedValue(undefined);
    service = new TaxonomySourceDiscoverySweepService(
      dataSource as never,
      discoveryScheduler as never,
      metrics as never,
    );
  });

  it('schedules a zero-coverage taxonomy and distinguishes a fresh request as not scheduled', async () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    dataSource.query.mockResolvedValue([
      {
        technologyInterestId: 'gap',
        requestStatus: 'completed',
        lastScheduledAt: new Date(now.getTime() - 60_000),
        activeSourceCount: '0',
      },
      {
        technologyInterestId: 'fresh',
        requestStatus: 'completed',
        lastScheduledAt: new Date(now.getTime() - 60_000),
        activeSourceCount: '1',
      },
    ]);
    discoveryScheduler.schedule.mockResolvedValueOnce(true);

    await expect(service.run(now)).resolves.toEqual({ scheduled: 1, skipped: 1, failed: 0 });
    expect(discoveryScheduler.schedule).toHaveBeenCalledWith('gap');
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'scheduled',
      reason: 'coverage_gap',
    });
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'not_scheduled',
      reason: 'fresh_request',
    });
  });

  it('reschedules stale requests, keeps duplicate/in-flight work idempotent, and records failures', async () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    dataSource.query.mockResolvedValue([
      {
        technologyInterestId: 'stale',
        requestStatus: 'completed',
        lastScheduledAt: null,
        activeSourceCount: '2',
      },
      {
        technologyInterestId: 'failed',
        requestStatus: 'failed',
        lastScheduledAt: null,
        activeSourceCount: '2',
      },
    ]);
    discoveryScheduler.schedule
      .mockImplementationOnce(() => Promise.resolve(true))
      .mockImplementationOnce(() => Promise.reject(new Error('Redis unavailable')));

    await expect(service.run(now)).resolves.toEqual({ scheduled: 1, skipped: 0, failed: 1 });
    expect(discoveryScheduler.schedule).toHaveBeenCalledTimes(2);
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'schedule_failed',
      reason: 'Error',
    });
  });

  it('records an idempotent no-op when the scheduler finds in-flight work', async () => {
    dataSource.query.mockResolvedValue([
      {
        technologyInterestId: 'in-flight',
        requestStatus: 'running',
        lastScheduledAt: null,
        activeSourceCount: '0',
      },
    ]);
    discoveryScheduler.schedule.mockResolvedValue(false);

    await expect(service.run()).resolves.toEqual({ scheduled: 0, skipped: 1, failed: 0 });
    expect(metrics.increment).toHaveBeenCalledWith('source_discovery_diagnostics_total', {
      outcome: 'not_scheduled',
      reason: 'in_flight',
    });
  });

  it('queries only taxonomy selected by a nondeleted user', async () => {
    const selected = {
      technologyInterestId: 'selected',
      requestStatus: 'completed',
      lastScheduledAt: null,
      activeSourceCount: '0',
    };
    const unselected = { ...selected, technologyInterestId: 'unselected' };
    dataSource.query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('user_technology_interests') &&
        sql.includes('selected_user."deletedAt" IS NULL')
          ? [selected]
          : [selected, unselected],
      ),
    );
    discoveryScheduler.schedule.mockResolvedValue(true);

    await expect(service.run()).resolves.toEqual({ scheduled: 1, skipped: 0, failed: 0 });
    const sql = dataSource.query.mock.calls[0][0] as string;
    expect(sql).toContain('FROM user_technology_interests selection');
    expect(sql).toContain('selection."technologyInterestId" = taxonomy.id');
    expect(sql).toContain('selected_user."deletedAt" IS NULL');
    expect(discoveryScheduler.schedule).toHaveBeenCalledTimes(1);
    expect(discoveryScheduler.schedule).toHaveBeenCalledWith('selected');
    expect(discoveryScheduler.schedule).not.toHaveBeenCalledWith('unselected');
  });
});
