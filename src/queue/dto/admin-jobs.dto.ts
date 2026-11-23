import { ApiProperty } from '@nestjs/swagger';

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
