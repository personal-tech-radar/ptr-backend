/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { SourceStatus } from '../../sources/entities/source.entity';
import { IngestionScheduleService } from './ingestion-schedule.service';

describe('IngestionScheduleService', () => {
  const sourceQb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const coverageRepo = { find: jest.fn() };
  const sourceRepo = { createQueryBuilder: jest.fn(() => sourceQb) };
  const service = new IngestionScheduleService(coverageRepo as any, sourceRepo as any);

  beforeEach(() => {
    jest.clearAllMocks();
    sourceQb.getMany.mockResolvedValue([]);
  });

  it('creates one prioritized ingestion job for a covered source', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'source',
        source: { status: SourceStatus.ACTIVE, lastAttemptAt: null, lastSuccessfulFetchAt: null },
      },
      {
        sourceId: 'source',
        source: { status: SourceStatus.ACTIVE, lastAttemptAt: null, lastSuccessfulFetchAt: null },
      },
    ]);
    await expect(service.findDue()).resolves.toEqual([{ sourceId: 'source', priority: 4 }]);
  });

  it('does not schedule a source before its shortest stream interval is due', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'source',
        source: { lastSuccessfulFetchAt: new Date('2026-07-31T11:30:00Z') },
      },
    ]);
    await expect(service.findDue(new Date('2026-07-31T12:00:00Z'))).resolves.toEqual([]);
  });

  it('uses the latest attempt when an older success exists', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'source',
        source: {
          status: SourceStatus.ACTIVE,
          enabled: true,
          lastSuccessfulFetchAt: new Date('2026-07-31T00:00:00Z'),
          lastAttemptAt: new Date('2026-07-31T11:50:00Z'),
        },
      },
    ]);

    await expect(service.findDue(new Date('2026-07-31T12:00:00Z'))).resolves.toEqual([]);
    await expect(service.findDue(new Date('2026-07-31T23:50:00Z'))).resolves.toEqual([
      { sourceId: 'source', priority: 4 },
    ]);
  });

  it('schedules a covered source with no fetch history', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'source',
        source: { status: SourceStatus.ACTIVE, enabled: true },
      },
    ]);

    await expect(service.findDue(new Date('2026-07-31T12:00:00Z'))).resolves.toEqual([
      { sourceId: 'source', priority: 4 },
    ]);
  });

  it('does not schedule disabled covered or uncovered sources', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'disabled-covered',
        source: { status: SourceStatus.DISABLED, enabled: false },
      },
    ]);
    sourceQb.getMany.mockResolvedValue([
      { id: 'disabled-uncovered', status: SourceStatus.DISABLED, enabled: false },
    ]);

    await expect(service.findDue(new Date('2026-07-31T12:00:00Z'))).resolves.toEqual([]);
  });

  it('keeps the one-hour cadence for uncovered sources', async () => {
    coverageRepo.find.mockResolvedValue([]);
    sourceQb.getMany.mockResolvedValue([
      {
        id: 'uncovered',
        status: SourceStatus.ACTIVE,
        enabled: true,
        lastSuccessfulFetchAt: new Date('2026-07-31T00:00:00Z'),
        lastAttemptAt: new Date('2026-07-31T00:30:00Z'),
      },
    ]);

    await expect(service.findDue(new Date('2026-07-31T01:29:00Z'))).resolves.toEqual([]);
    await expect(service.findDue(new Date('2026-07-31T01:30:00Z'))).resolves.toEqual([
      { sourceId: 'uncovered', priority: 4 },
    ]);
  });

  it('schedules a taxonomy candidate without a legacy stream association', async () => {
    coverageRepo.find.mockResolvedValue([
      {
        sourceId: 'candidate-source',
        source: {
          status: SourceStatus.CANDIDATE,
          lastAttemptAt: null,
          lastSuccessfulFetchAt: null,
        },
      },
    ]);

    await expect(service.findDue()).resolves.toEqual([
      { sourceId: 'candidate-source', priority: 4 },
    ]);
  });
});
