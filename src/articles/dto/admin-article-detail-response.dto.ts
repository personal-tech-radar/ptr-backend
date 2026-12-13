import { ApiProperty } from '@nestjs/swagger';
import { ArticleResponseDto } from './article-response.dto';
import { SourceType } from '../../sources/entities/source.entity';
import {
  ArticleAnalysis,
  ArticleComplexityLevel,
  ArticleMaterialType,
  ProtectContent,
} from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleSkipReason, ContentExtractionMethod } from '../entities/article.entity';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';

export class ArticleSourceResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() url: string;
  @ApiProperty({ enum: SourceType }) type: SourceType;
}

export class ArticleTaxonomyResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['technology', 'interest'] }) kind: string;
}

export class AdminArticleAnalysisResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() articleId: string;
  @ApiProperty({ type: Boolean, nullable: true }) preScreenIsRelevant: boolean | null;
  @ApiProperty({ type: String, nullable: true }) preScreenReason: string | null;
  @ApiProperty({ type: String, nullable: true }) shortSummary: string | null;
  @ApiProperty({ type: String, nullable: true }) displayHeadline: string | null;
  @ApiProperty({ type: String, nullable: true }) affectedTechnology: string | null;
  @ApiProperty({ type: String, nullable: true }) longSummary: string | null;
  @ApiProperty({ type: String, nullable: true }) whyItMatters: string | null;
  @ApiProperty({ type: String, nullable: true }) practicalValue: string | null;
  @ApiProperty({ type: Object, nullable: true }) protectContent: ProtectContent | null;
  @ApiProperty({ type: Date, nullable: true }) preScreenAt: Date | null;
  @ApiProperty({ type: Date, nullable: true }) fullAnalysisAt: Date | null;
  @ApiProperty({ type: Number, nullable: true }) relevanceScore: number | null;
  @ApiProperty({ type: Number, nullable: true }) qualityScore: number | null;
  @ApiProperty({ type: Number, nullable: true }) finalScore: number | null;
  @ApiProperty({ type: Number, nullable: true }) urgencyScore: number | null;
  @ApiProperty() shouldIncludeInDailyDigest: boolean;
  @ApiProperty() shouldIncludeInWeeklyDigest: boolean;
  @ApiProperty() evergreen: boolean;
  @ApiProperty() breakingChanges: boolean;
  @ApiProperty({ type: [String], nullable: true }) tags: string[] | null;
  @ApiProperty({ enum: ArticleComplexityLevel, nullable: true })
  complexityLevel: ArticleComplexityLevel | null;
  @ApiProperty({ enum: ArticleMaterialType, nullable: true })
  materialType: ArticleMaterialType | null;
  @ApiProperty({ type: Object, nullable: true, additionalProperties: true })
  releaseData: Record<string, unknown> | null;
  @ApiProperty({ type: Object, nullable: true, additionalProperties: true })
  securityData: Record<string, unknown> | null;
  @ApiProperty({ type: Date, nullable: true }) deletedAt: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export function toAdminAnalysisDto(
  analysis: ArticleAnalysis | null,
): AdminArticleAnalysisResponseDto | null {
  if (!analysis) return null;
  const numeric = (value: number | null) => (value === null ? null : Number(value));
  return {
    id: analysis.id,
    articleId: analysis.articleId,
    preScreenIsRelevant: analysis.preScreenIsRelevant,
    preScreenReason: analysis.preScreenReason,
    shortSummary: analysis.shortSummary,
    displayHeadline: analysis.displayHeadline,
    affectedTechnology: analysis.affectedTechnology,
    longSummary: analysis.longSummary,
    whyItMatters: analysis.whyItMatters,
    practicalValue: analysis.practicalValue,
    protectContent: analysis.protectContent,
    preScreenAt: analysis.preScreenAt,
    fullAnalysisAt: analysis.fullAnalysisAt,
    relevanceScore: numeric(analysis.relevanceScore),
    qualityScore: numeric(analysis.qualityScore),
    finalScore: numeric(analysis.finalScore),
    urgencyScore: numeric(analysis.urgencyScore),
    shouldIncludeInDailyDigest: analysis.shouldIncludeInDailyDigest,
    shouldIncludeInWeeklyDigest: analysis.shouldIncludeInWeeklyDigest,
    evergreen: analysis.evergreen,
    breakingChanges: analysis.breakingChanges,
    tags: analysis.tags,
    complexityLevel: analysis.complexityLevel,
    materialType: analysis.materialType,
    releaseData: analysis.releaseData,
    securityData: analysis.securityData,
    deletedAt: analysis.deletedAt,
    createdAt: analysis.createdAt,
    updatedAt: analysis.updatedAt,
  };
}

export class AdminArticleListItemDto extends ArticleResponseDto {
  @ApiProperty({ enum: ArticleSkipReason, nullable: true })
  skipReason: ArticleSkipReason | null;
  @ApiProperty({ type: ArticleSourceResponseDto, nullable: true })
  source: ArticleSourceResponseDto | null;
  @ApiProperty({ enum: ContentExtractionMethod }) contentExtractionMethod: ContentExtractionMethod;
  @ApiProperty({ type: Date, nullable: true }) contentFetchedAt: Date | null;
  @ApiProperty({ type: Number, nullable: true }) qualityScore: number | null;
  @ApiProperty({ type: Number, nullable: true }) finalScore: number | null;
}

export class PaginatedAdminArticleResponseDto extends PaginatedResponseDto<AdminArticleListItemDto> {
  @ApiProperty({ type: [AdminArticleListItemDto] }) declare data: AdminArticleListItemDto[];
}

export class AdminArticleDetailResponseDto extends AdminArticleListItemDto {
  @ApiProperty({ type: String, nullable: true }) rawContent: string | null;
  @ApiProperty({ type: Object, nullable: true, additionalProperties: true })
  contentExtractionConfig: Record<string, unknown> | null;
  @ApiProperty({ type: AdminArticleAnalysisResponseDto, nullable: true })
  analysis: AdminArticleAnalysisResponseDto | null;
  @ApiProperty({ type: [ArticleTaxonomyResponseDto] }) technologies: ArticleTaxonomyResponseDto[];
  @ApiProperty({ type: [ArticleTaxonomyResponseDto] }) interests: ArticleTaxonomyResponseDto[];
}
