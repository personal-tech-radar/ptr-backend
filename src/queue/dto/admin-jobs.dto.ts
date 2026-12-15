import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Min } from 'class-validator';

export const ADMIN_QUEUE_NAMES = [
  'feed-fetch',
  'article-analysis',
  'digest',
  'web-source-browser-fetch',
  'taxonomy-source-discovery',
] as const;
export type AdminQueueName = (typeof ADMIN_QUEUE_NAMES)[number];
export const ADMIN_JOB_STATES = [
  'waiting',
  'active',
  'delayed',
  'paused',
  'prioritized',
  'failed',
  'completed',
  'waiting-children',
] as const;
export type AdminJobState = (typeof ADMIN_JOB_STATES)[number];
export const ADMIN_JOB_TYPES = [
  'fetch-source',
  'analyze-article',
  'digest-sweep',
  'send-personal-digest',
  'browser-fetch-source',
  'discover-taxonomy-sources',
  'process-source-candidate',
  'cleanup-technical-history',
  'resend-digest',
] as const;
export type AdminJobType = (typeof ADMIN_JOB_TYPES)[number];

export interface AdminSkippedSourceResult {
  outcome: 'skipped';
  reason: 'source_missing';
  sourceId: string;
}

export interface AdminCleanupResult {
  outcome: 'completed';
  cutoff: string;
  removed: {
    ingestionAttempts: number;
    discoveryQuotaRecords: number;
    discoveryRequests: number;
  };
}

export type AdminJobResult = AdminSkippedSourceResult | AdminCleanupResult;

export class AdminJobsQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_QUEUE_NAMES })
  @IsOptional()
  @IsEnum(ADMIN_QUEUE_NAMES)
  queue?: AdminQueueName;
  @ApiPropertyOptional({ enum: ADMIN_JOB_STATES })
  @IsOptional()
  @IsEnum(ADMIN_JOB_STATES)
  state?: AdminJobState;
  @ApiPropertyOptional({ enum: ADMIN_JOB_TYPES })
  @IsOptional()
  @IsEnum(ADMIN_JOB_TYPES)
  jobType?: AdminJobType;
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit = 20;
}

export class AdminJobReferenceDto {
  @ApiProperty({ enum: ['source', 'article', 'candidate', 'taxonomy', 'digest', 'user'] })
  type: 'source' | 'article' | 'candidate' | 'taxonomy' | 'digest' | 'user';
  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' }) id: string;
}

export class AdminJobDto {
  @ApiProperty({ example: 'article-analysis' }) queue: AdminQueueName;
  @ApiProperty({ example: 'article-123' }) id: string;
  @ApiProperty({ enum: ADMIN_JOB_TYPES, example: 'analyze-article' }) type: AdminJobType;
  @ApiProperty({ enum: ADMIN_JOB_TYPES, example: 'analyze-article' }) name: AdminJobType;
  @ApiProperty({ enum: ADMIN_JOB_STATES }) state: AdminJobState | 'unknown';
  @ApiProperty({ example: 1763899200000 }) timestamp: number;
  @ApiProperty({ nullable: true }) processedOn: number | null;
  @ApiProperty({ nullable: true }) finishedOn: number | null;
  @ApiProperty({ example: 1 }) attemptsMade: number;
  @ApiProperty({ example: 3 }) attempts: number;
  @ApiProperty({ nullable: true }) failedReason: string | null;
  @ApiProperty({ type: [String], description: 'Diagnostics retained from previous attempts' })
  attemptErrors: string[];
  @ApiProperty({ type: AdminJobReferenceDto, nullable: true })
  reference: AdminJobReferenceDto | null;
  @ApiProperty({
    nullable: true,
    description: 'Allowlisted worker return value; raw BullMQ return values are never exposed',
  })
  result: AdminJobResult | null;
}

export class AdminJobsMetaDto {
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() total: number;
  @ApiProperty() totalPages: number;
}

export class AdminJobsResponseDto {
  @ApiProperty({ type: [AdminJobDto] }) data: AdminJobDto[];
  @ApiProperty({ type: AdminJobsMetaDto }) meta: AdminJobsMetaDto;
}

export class AdminFailedJobDto {
  @ApiProperty({ example: 'article-analysis' }) queue: string;
  @ApiProperty({ example: 'article-123' }) id: string;
  @ApiProperty({ example: 'analyze-article' }) name: string;
  @ApiProperty({ example: 'Provider request failed' }) failedReason: string;
  @ApiProperty({ example: 3 }) attemptsMade: number;
  @ApiProperty({ example: 1763899200000 }) timestamp: number;
}

export class AdminFailedJobsMetaDto {
  @ApiProperty({ example: 1 }) page: number;
  @ApiProperty({ example: 20 }) limit: number;
  @ApiProperty({ example: 2 }) total: number;
  @ApiProperty({ example: 1 }) totalPages: number;
}

export class AdminFailedJobsResponseDto {
  @ApiProperty({ type: [AdminFailedJobDto] }) data: AdminFailedJobDto[];
  @ApiProperty({ type: AdminFailedJobsMetaDto }) meta: AdminFailedJobsMetaDto;
}

export class QueueStateCountsDto {
  @ApiProperty({ example: 2 }) waiting: number;
  @ApiProperty({ example: 1 }) active: number;
  @ApiProperty({ example: 18 }) completed: number;
  @ApiProperty({ example: 0 }) failed: number;
  @ApiProperty({ example: 3 }) delayed: number;
  @ApiProperty({ example: 0 }) paused: number;
  @ApiProperty({ example: 0 }) prioritized: number;
}

export class AdminJobsSummaryDto {
  @ApiProperty({ type: QueueStateCountsDto })
  'feed-fetch': QueueStateCountsDto;

  @ApiProperty({ type: QueueStateCountsDto })
  'article-analysis': QueueStateCountsDto;

  @ApiProperty({ type: QueueStateCountsDto })
  digest: QueueStateCountsDto;

  @ApiProperty({ type: QueueStateCountsDto })
  'web-source-browser-fetch': QueueStateCountsDto;

  @ApiProperty({ type: QueueStateCountsDto })
  'taxonomy-source-discovery': QueueStateCountsDto;
}
