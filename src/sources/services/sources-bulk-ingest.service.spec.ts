import { AdminBulkSelection } from '../../common/dto/admin-bulk-enqueue.dto';
import { SourcesService } from './sources.service';

describe('SourcesService.bulkRetryIngestion', () => {
  const sourceRepo = { find: jest.fn() };
  const queueService = { prepareFetchSourceRetry: jest.fn() };
  let service: SourcesService;
  const source = (id: string) => ({ id });

  beforeEach(() => {
    jest.resetAllMocks();
    queueService.prepareFetchSourceRetry.mockResolvedValue({
      jobId: 'source-source-1-1',
      created: true,
      state: 'waiting',
    });
    service = Object.create(SourcesService.prototype) as SourcesService;
    Object.assign(service, { sourceRepo, queueService });
  });

  it('enqueues selected eligible sources once and reports unknown IDs', async () => {
    const first = '11111111-1111-4111-8111-111111111111';
    const missing = '22222222-2222-4222-8222-222222222222';
    sourceRepo.find.mockResolvedValue([source(first)]);

    await expect(
      service.bulkRetryIngestion({ selection: AdminBulkSelection.SELECTED, ids: [first, missing] }),
    ).resolves.toMatchObject({ matched: 1, accepted: 1, skipped: 1, failed: 0 });
    expect(queueService.prepareFetchSourceRetry).toHaveBeenCalledTimes(1);
    const addCalls = queueService.prepareFetchSourceRetry.mock.calls as unknown as Array<
      [string, number]
    >;
    expect(addCalls[0][0]).toBe(first);
    expect(addCalls[0][1]).toEqual(expect.any(Number));
  });

  it('traverses all sources with keyset pages and preserves a fixed bucket', async () => {
    const second = Array.from({ length: 2 }, (_, index) =>
      source(`22222222-2222-4222-8222-${String(index + 1).padStart(12, '0')}`),
    );
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
    }));
    sourceRepo.find.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(second);

    await expect(
      service.bulkRetryIngestion({ selection: AdminBulkSelection.ALL }),
    ).resolves.toMatchObject({
      matched: 102,
      accepted: 102,
    });
    expect(sourceRepo.find).toHaveBeenCalledTimes(2);
    const addCalls = queueService.prepareFetchSourceRetry.mock.calls as unknown as Array<
      [string, number]
    >;
    expect(addCalls[0][1]).toBe(addCalls[100][1]);
    const findCalls = sourceRepo.find.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect(findCalls[1][0].where).toBeDefined();
    expect(findCalls[1][0].where.id).toBeDefined();
  });

  it('deduplicates repeated selected IDs before querying and enqueuing', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    sourceRepo.find.mockResolvedValue([source(id)]);

    await service.bulkRetryIngestion({
      selection: AdminBulkSelection.SELECTED,
      ids: [id, id],
    });

    expect(queueService.prepareFetchSourceRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps failures visible and marks already queued items without re-enqueueing', async () => {
    const first = '11111111-1111-4111-8111-111111111111';
    const second = '22222222-2222-4222-8222-222222222222';
    sourceRepo.find.mockResolvedValue([source(first), source(second)]);
    queueService.prepareFetchSourceRetry.mockImplementation((id: string) =>
      id === first
        ? { jobId: `source-${id}-1`, created: false, state: 'active' }
        : Promise.reject(new Error('Redis unavailable')),
    );

    await expect(
      service.bulkRetryIngestion({ selection: AdminBulkSelection.SELECTED, ids: [first, second] }),
    ).resolves.toMatchObject({
      matched: 2,
      accepted: 0,
      alreadyQueued: 1,
      failed: 1,
      details: [{ id: second, outcome: 'failed', reason: 'enqueue_failed' }],
    });
    expect(queueService.prepareFetchSourceRetry).toHaveBeenCalledTimes(2);
  });
});
