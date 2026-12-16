import {
  AdminBulkEnqueueResponseDto,
  AdminBulkSelectionDto,
} from '../../common/dto/admin-bulk-enqueue.dto';

export {
  AdminBulkSelection,
  AdminBulkEnqueueResponseDto,
} from '../../common/dto/admin-bulk-enqueue.dto';

export class AdminBulkIngestDto extends AdminBulkSelectionDto {}

export { AdminBulkEnqueueResponseDto as AdminBulkIngestResponseDto };
