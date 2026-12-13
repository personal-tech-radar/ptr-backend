import { TaxonomySourceDiscoveryStatus } from '../entities/taxonomy-source-discovery-request.entity';
import { TechnologyInterest } from '../entities/technology-interest.entity';
import { TaxonomySourceDiscoveryRequest } from '../entities/taxonomy-source-discovery-request.entity';
import {
  TAXONOMY_DISCOVERY_COOLDOWN_MS,
  TaxonomySourceDiscoverySchedulerService,
} from './taxonomy-source-discovery-scheduler.service';

describe('TaxonomySourceDiscoverySchedulerService', () => {
  const taxonomy = { id: 'taxonomy-1' };
  let request: Partial<TaxonomySourceDiscoveryRequest> | null;
  const manager = {
    findOne: jest.fn<Promise<unknown>, [unknown]>(),
    create: jest.fn<
      Partial<TaxonomySourceDiscoveryRequest>,
      [unknown, Partial<TaxonomySourceDiscoveryRequest>]
    >((_entity, value) => ({ ...value })),
    save: jest.fn<
      Promise<Partial<TaxonomySourceDiscoveryRequest>>,
      [unknown, Partial<TaxonomySourceDiscoveryRequest>]
    >(),
  };
  const dataSource = {
    transaction: jest.fn<Promise<unknown>, [(manager: typeof manager) => Promise<unknown>]>(),
  };
  const queue = {
    prepareTaxonomySourceDiscoveryRetry: jest.fn(),
    activatePreparedTaxonomySourceDiscoveryRetry: jest.fn(),
    compensatePreparedTaxonomySourceDiscoveryRetry: jest.fn(),
    hasTaxonomySourceDiscoveryRetryJob: jest.fn(),
  };
  let service: TaxonomySourceDiscoverySchedulerService;

  beforeEach(() => {
    jest.clearAllMocks();
    request = null;
    manager.findOne.mockImplementation((entity) =>
      entity === TechnologyInterest ? Promise.resolve(taxonomy) : Promise.resolve(request),
    );
    manager.save.mockImplementation((_entity, value) => {
      request = value;
      return Promise.resolve(value);
    });
    dataSource.transaction.mockImplementation((work) => work(manager));
    queue.prepareTaxonomySourceDiscoveryRetry.mockResolvedValue({
      jobId: 'taxonomy-taxonomy-1',
      created: true,
      state: 'delayed',
    });
    service = new TaxonomySourceDiscoverySchedulerService(dataSource as never, queue as never);
  });

  it('schedules once and skips repeated selection while queued', async () => {
    await expect(service.schedule('taxonomy-1', 'user-1')).resolves.toBe(true);
    await expect(service.schedule('taxonomy-1', 'user-2')).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
    expect(request?.status).toBe(TaxonomySourceDiscoveryStatus.QUEUED);
  });

  it('persists failed intent after enqueue failure and recovers it on repeat selection', async () => {
    queue.prepareTaxonomySourceDiscoveryRetry.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(service.schedule('taxonomy-1', 'user-1')).rejects.toThrow('Redis unavailable');
    expect(request).toMatchObject({
      status: TaxonomySourceDiscoveryStatus.FAILED,
      lastScheduledAt: null,
    });

    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(true);
    expect(request?.status).toBe(TaxonomySourceDiscoveryStatus.QUEUED);
    expect(request?.lastScheduledAt).toBeInstanceOf(Date);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(2);
  });

  it('recovers committed intent after the scheduler request read fails', async () => {
    request = { status: TaxonomySourceDiscoveryStatus.FAILED, lastScheduledAt: null };
    manager.findOne.mockImplementationOnce(() => Promise.resolve(taxonomy));
    manager.findOne.mockRejectedValueOnce(new Error('Database request read failed'));

    await expect(service.schedule('taxonomy-1', 'user-1')).rejects.toThrow(
      'Database request read failed',
    );
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.FAILED);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(true);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
  });

  it('recovers committed intent after the scheduler request save fails', async () => {
    request = { status: TaxonomySourceDiscoveryStatus.FAILED, lastScheduledAt: null };
    manager.save.mockRejectedValueOnce(new Error('Database request save failed'));

    await expect(service.schedule('taxonomy-1', 'user-1')).rejects.toThrow(
      'Database request save failed',
    );
    expect(queue.compensatePreparedTaxonomySourceDiscoveryRetry).toHaveBeenCalledWith(
      'taxonomy-taxonomy-1',
    );
    // The transaction rolled back, leaving the intent committed by the selection transaction.
    request = { status: TaxonomySourceDiscoveryStatus.FAILED, lastScheduledAt: null };
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(true);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(2);
    expect(queue.activatePreparedTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
  });

  it('recovers an admin-cancelled request only after cooldown, with one replacement', async () => {
    request = {
      status: TaxonomySourceDiscoveryStatus.FAILED,
      lastScheduledAt: new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS + 60_000),
      failedAt: new Date(),
      lastError: 'Cancelled by administrator',
    };
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).not.toHaveBeenCalled();
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.FAILED);

    request.lastScheduledAt = new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS - 60_000);
    queue.hasTaxonomySourceDiscoveryRetryJob.mockResolvedValue(false);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(true);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
    expect(queue.activatePreparedTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
  });

  it('does not replace a live queued job after cooldown', async () => {
    request = {
      status: TaxonomySourceDiscoveryStatus.QUEUED,
      lastScheduledAt: new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS - 60_000),
    };
    queue.hasTaxonomySourceDiscoveryRetryJob.mockResolvedValue(true);
    await expect(service.schedule('taxonomy-1', 'user-1', true)).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).not.toHaveBeenCalled();
  });

  it('does not schedule a terminal request until seven days have elapsed', async () => {
    request = {
      status: TaxonomySourceDiscoveryStatus.COMPLETED,
      lastScheduledAt: new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS + 60_000),
    };
    await expect(service.schedule('taxonomy-1')).resolves.toBe(false);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).not.toHaveBeenCalled();

    request.lastScheduledAt = new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS - 60_000);
    await expect(service.schedule('taxonomy-1')).resolves.toBe(true);
    expect(request.status).toBe(TaxonomySourceDiscoveryStatus.QUEUED);
  });

  it('does not create a second job when BullMQ already has in-flight work', async () => {
    request = {
      status: TaxonomySourceDiscoveryStatus.COMPLETED,
      lastScheduledAt: new Date(Date.now() - TAXONOMY_DISCOVERY_COOLDOWN_MS - 60_000),
    };
    queue.prepareTaxonomySourceDiscoveryRetry.mockResolvedValue({
      jobId: 'taxonomy-taxonomy-1',
      created: false,
      state: 'active',
    });
    await expect(service.schedule('taxonomy-1')).resolves.toBe(false);
    expect(manager.save).not.toHaveBeenCalled();
  });

  it('serializes concurrent selection requests on the taxonomy lock', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    let tail = Promise.resolve();
    dataSource.transaction.mockImplementation((work) => {
      const run = tail.then(async () => {
        if (first) {
          first = false;
          await gate;
        }
        return work(manager);
      });
      tail = run.then(() => undefined);
      return run;
    });
    const a = service.schedule('taxonomy-1', 'user-1');
    const b = service.schedule('taxonomy-1', 'user-2');
    release();
    await expect(Promise.all([a, b])).resolves.toEqual([true, false]);
    expect(queue.prepareTaxonomySourceDiscoveryRetry).toHaveBeenCalledTimes(1);
  });
});
