import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ContentClassification,
  ProtectContent,
} from '../../ai-analysis/entities/article-analysis.entity';

export class PublicTaxonomyItemDto {
  @ApiProperty()
  id: string;
  @ApiProperty()
  name: string;
}

export class PublicArticleResponseDto {
  @ApiProperty()
  id: string;
  @ApiProperty()
  title: string;
  @ApiProperty({ description: 'Grounded readable headline for portal presentation.' })
  displayHeadline: string;
  @ApiPropertyOptional({ nullable: true })
  affectedTechnology: string | null;
  @ApiProperty()
  originalUrl: string;
  @ApiProperty()
  publicRedirectUrl: string;
  @ApiProperty()
  source: { id: string; name: string; type: string };
  @ApiPropertyOptional()
  author: string | null;
  @ApiPropertyOptional()
  publishedAt: Date | null;
  @ApiPropertyOptional()
  summary: string | null;
  @ApiPropertyOptional({ description: 'Detailed three-paragraph article-page summary.' })
  longSummary: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Why this article matters to the reader.' })
  whyItMatters: string | null;
  @ApiPropertyOptional({ type: Object, nullable: true })
  protectContent: ProtectContent | null;
  @ApiPropertyOptional({ enum: ContentClassification, nullable: true })
  contentClassification: ContentClassification | null;
  @ApiProperty({ type: [PublicTaxonomyItemDto] })
  technologies: PublicTaxonomyItemDto[];
  @ApiProperty({ type: [PublicTaxonomyItemDto] })
  interests: PublicTaxonomyItemDto[];
  @ApiPropertyOptional()
  qualityScore: number | null;
  @ApiProperty()
  publicClickCount: number;
  @ApiProperty()
  personalTrackedOpenCount: number;
  @ApiProperty()
  totalClickCount: number;
  @ApiProperty()
  createdAt: Date;
  @ApiProperty()
  updatedAt: Date;
}
