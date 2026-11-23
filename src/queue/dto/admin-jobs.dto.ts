import { ApiProperty } from '@nestjs/swagger';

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
