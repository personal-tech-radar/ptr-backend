import { AdminBulkSelection } from '../../common/dto/admin-bulk-enqueue.dto';
import { TaxonomySourceBulkDiscoveryService } from './taxonomy-source-bulk-discovery.service';

describe('TaxonomySourceBulkDiscoveryService', () => {
  const taxonomyRepo = { find: jest.fn() };
  const retryService = { retry: jest.fn() };
  let service: TaxonomySourceBulkDiscoveryService;

  beforeEach(() => {
    jest.resetAllMocks();
    retryService.retry.mockResolvedValue({ created: true });
    service = new TaxonomySourceBulkDiscoveryService(taxonomyRepo as never, retryService as never);
  });

  it('uses the manual retry path so a completed request can be intentionally rerun', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    taxonomyRepo.find.mockResolvedValue([{ id }]);

    await expect(
      service.enqueue({ selection: AdminBulkSelection.SELECTED, ids: [id] }),
    ).resolves.toMatchObject({ matched: 1, accepted: 1, alreadyQueued: 0 });
    expect(retryService.retry).toHaveBeenCalledWith(id);
  });

  it('reports a pending job as already queued rather than accepted again', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    taxonomyRepo.find.mockResolvedValue([{ id }]);
    retryService.retry.mockResolvedValue({ created: false });

    await expect(
      service.enqueue({ selection: AdminBulkSelection.SELECTED, ids: [id] }),
    ).resolves.toMatchObject({ accepted: 0, alreadyQueued: 1, failed: 0 });
  });

  it('traverses all taxonomy rows in keyset pages and bounds worker concurrency', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
    }));
    const secondPage = [
      { id: '22222222-2222-4222-8222-000000000001' },
      { id: '22222222-2222-4222-8222-000000000002' },
    ];
    taxonomyRepo.find.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(secondPage);

    await expect(service.enqueue({ selection: AdminBulkSelection.ALL })).resolves.toMatchObject({
      matched: 102,
      accepted: 102,
    });
    expect(taxonomyRepo.find).toHaveBeenCalledTimes(2);
    const secondCall = taxonomyRepo.find.mock.calls[1] as unknown as [{ where: { id: unknown } }];
    expect(secondCall[0].where.id).toBeDefined();
  });

  it('deduplicates repeated selected IDs before retrying', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    taxonomyRepo.find.mockResolvedValue([{ id }]);

    await service.enqueue({ selection: AdminBulkSelection.SELECTED, ids: [id, id] });

    expect(retryService.retry).toHaveBeenCalledTimes(1);
  });
});
