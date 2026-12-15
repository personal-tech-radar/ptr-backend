import {
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AdministratorAuthGuard } from '../../administrators/guards/administrator-auth.guard';
import {
  AdminFailedJobsResponseDto,
  AdminJobDto,
  AdminJobsQueryDto,
  AdminJobsResponseDto,
  AdminJobsSummaryDto,
} from '../dto/admin-jobs.dto';
import { QueueService } from '../services/queue.service';

@ApiTags('Admin - Jobs')
@ApiBearerAuth('administrator-bearer')
@UseGuards(AdministratorAuthGuard)
@Controller('admin/jobs')
export class AdminJobsController {
  constructor(private readonly queueService: QueueService) {}

  @Get()
  @ApiOperation({ summary: 'List BullMQ jobs with filtering and pagination' })
  @ApiResponse({ status: 200, type: AdminJobsResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid administrator token' })
  list(@Query() query: AdminJobsQueryDto): Promise<AdminJobsResponseDto> {
    return this.queueService.listJobs(
      query.queue,
      query.state,
      query.page,
      query.limit,
      query.jobType,
    );
  }

  @Get('failed')
  @ApiOperation({
    summary: 'List failed BullMQ jobs',
    description:
      'Returns a paginated view of failed jobs across supported queues or one selected queue, including failure and timing details needed for operational diagnosis.',
  })
  @ApiResponse({ status: 200, type: AdminFailedJobsResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid administrator token' })
  failed(
    @Query('queue') queue?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '20',
  ): Promise<AdminFailedJobsResponseDto> {
    return this.queueService.listFailedJobs(queue, Number(page), Number(limit));
  }

  @Get('summary')
  @ApiOperation({ summary: 'Summarize supported queue states' })
  @ApiResponse({ status: 200, type: AdminJobsSummaryDto })
  summary(): Promise<AdminJobsSummaryDto> {
    return this.queueService.summarizeQueues();
  }

  @Get(':queue/:jobId')
  @ApiOperation({ summary: 'Get one BullMQ job' })
  @ApiResponse({ status: 200, type: AdminJobDto })
  @ApiResponse({ status: 404, description: 'Queue or job not found' })
  async detail(@Param('queue') queue: string, @Param('jobId') jobId: string): Promise<AdminJobDto> {
    const job = await this.queueService.getJob(queue, jobId);
    if (!job) throw new NotFoundException('Queue or job not found');
    return job;
  }

  @Delete(':queue/:jobId')
  @ApiOperation({
    summary: 'Cancel a safely removable queue job',
    description:
      'Cancels a job only when BullMQ reports it as pending, delayed, or paused. Active or completed work is not forcefully deleted, and queue history cannot be arbitrarily purged through this endpoint.',
  })
  @ApiResponse({ status: 200, description: 'Pending job cancelled' })
  @ApiResponse({ status: 401, description: 'Invalid administrator token' })
  @ApiResponse({ status: 409, description: 'Job is not in a safely cancellable state' })
  async cancel(@Param('queue') queue: string, @Param('jobId') jobId: string) {
    const cancelled = await this.queueService.cancelPendingJob(queue, jobId);
    if (!cancelled)
      throw new ConflictException('Only pending, delayed, or paused jobs can be cancelled safely');
    return { cancelled: true };
  }
}
