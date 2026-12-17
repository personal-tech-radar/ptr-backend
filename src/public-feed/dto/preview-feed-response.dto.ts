import { ApiProperty } from '@nestjs/swagger';
import { PreviewFeedArticleItemDto } from './preview-feed-article-item.dto';
import { PipelineStatisticsDto } from './pipeline-statistics.dto';

// Deliberately not a PaginatedResponseDto shape — the preview endpoint returns a single flat,
// independently capped direction lists rather than a paginated collection.
export class PreviewFeedResponseDto {
  @ApiProperty({ type: [PreviewFeedArticleItemDto] })
  data: PreviewFeedArticleItemDto[];

  @ApiProperty({ nullable: true, description: 'Selected UTC publication day, or null when empty.' })
  selectedDate: string | null;

  @ApiProperty({ type: PipelineStatisticsDto })
  meta: PipelineStatisticsDto;
}
