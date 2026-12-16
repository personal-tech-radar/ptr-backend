import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AdministratorAuthGuard } from '../../administrators/guards/administrator-auth.guard';
import { AdminBulkIngestDto } from '../dto/admin-bulk-ingest.dto';
import { SourcesController } from './sources.controller';

describe('SourcesController bulk ingestion', () => {
  it('keeps every admin source route behind the administrator guard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SourcesController)).toEqual([
      AdministratorAuthGuard,
    ]);
  });

  it('delegates bulk enqueue without doing work in the controller', async () => {
    const sourcesService = { bulkRetryIngestion: jest.fn() };
    const controller = new SourcesController(sourcesService as never);
    const dto: AdminBulkIngestDto = {
      selection: 'selected',
      ids: ['11111111-1111-4111-8111-111111111111'],
    };
    const response = {
      selection: 'selected',
      matched: 1,
      accepted: 1,
      alreadyQueued: 0,
      skipped: 0,
      failed: 0,
      details: [],
      detailsTruncated: false,
    };
    sourcesService.bulkRetryIngestion.mockResolvedValue(response);

    await expect(controller.bulkRetryIngestion(dto)).resolves.toBe(response);
    expect(sourcesService.bulkRetryIngestion).toHaveBeenCalledWith(dto);
  });
});
