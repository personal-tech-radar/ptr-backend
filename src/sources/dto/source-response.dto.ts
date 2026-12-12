import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SourceDirection,
  SourceMaturity,
  SourceRole,
  SourceStatus,
  SourceType,
} from '../entities/source.entity';
import { WebConfigResponseDto } from './web-config.dto';

export class SourceResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  url: string;

  @ApiProperty({ enum: SourceType })
  type: SourceType;

  @ApiProperty({ enum: SourceRole })
  role: SourceRole;

  @ApiProperty({ enum: SourceDirection, isArray: true })
  eligibleDirections: SourceDirection[];

  @ApiPropertyOptional({ enum: SourceDirection, nullable: true })
  preferredDirection: SourceDirection | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ enum: SourceStatus })
  status: SourceStatus;

  @ApiProperty({ enum: SourceMaturity })
  maturity: SourceMaturity;

  @ApiPropertyOptional({ description: 'Distinct scheduled Daily articles observed for promotion' })
  promotionEvidenceCount?: number;

  @ApiPropertyOptional({ description: 'Promotion evidence progress, capped at three' })
  promotionProgress?: number;

  @ApiProperty()
  consecutiveFailures: number;

  @ApiPropertyOptional()
  lastSuccessfulFetchAt: Date | null;

  @ApiPropertyOptional()
  lastAttemptAt: Date | null;

  @ApiPropertyOptional()
  lastError: string | null;

  @ApiProperty()
  processedArticleCount: number;

  @ApiPropertyOptional()
  nextScheduledFetchAt?: Date | null;

  @ApiPropertyOptional({ type: [Object] })
  associatedTechnologies?: Array<{ id: string; name: string }>;

  @ApiPropertyOptional({ type: [Object] })
  associatedInterests?: Array<{ id: string; name: string }>;

  @ApiProperty()
  trustScore: number;

  @ApiPropertyOptional()
  lastCheckedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiPropertyOptional({
    description: 'Discovery/extraction configuration, present only for sources of type "web"',
    type: () => WebConfigResponseDto,
  })
  webConfig?: WebConfigResponseDto;
}
