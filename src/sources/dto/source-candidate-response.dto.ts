import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SourceCandidate,
  SourceCandidateDetectedType,
  SourceCandidateStatus,
  SourceDiscoveryOrigin,
} from '../entities/source-candidate.entity';
import {
  SourceDirection,
  SourceMaturity,
  SourceRole,
  SourceStatus,
} from '../entities/source.entity';

export class SourceCandidateResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  normalizedUrl: string;

  @ApiProperty()
  domain: string;

  @ApiPropertyOptional()
  seedKey: string | null;

  @ApiProperty({ enum: SourceDiscoveryOrigin })
  origin: SourceDiscoveryOrigin;

  @ApiPropertyOptional()
  technologyInterestId: string | null;

  @ApiPropertyOptional()
  technologyInterestName: string | null;

  @ApiPropertyOptional()
  proposedName: string | null;

  @ApiPropertyOptional()
  relevanceReason: string | null;

  @ApiProperty({ enum: SourceRole })
  role: SourceRole;

  @ApiProperty({ enum: SourceDirection, isArray: true })
  eligibleDirections: SourceDirection[];

  @ApiPropertyOptional({ enum: SourceDirection, nullable: true })
  preferredDirection: SourceDirection | null;

  @ApiProperty({ enum: SourceCandidateStatus })
  status: SourceCandidateStatus;

  @ApiPropertyOptional({ enum: SourceCandidateDetectedType })
  detectedType: SourceCandidateDetectedType | null;

  @ApiPropertyOptional()
  proposedConfig: Record<string, unknown> | null;

  @ApiPropertyOptional()
  validationError: string | null;

  @ApiPropertyOptional()
  rejectionCode: string | null;

  @ApiPropertyOptional()
  activatedSourceId: string | null;

  @ApiPropertyOptional({ enum: SourceStatus, nullable: true })
  activatedSourceStatus: SourceStatus | null;

  @ApiPropertyOptional({ enum: SourceMaturity, nullable: true })
  activatedSourceMaturity: SourceMaturity | null;

  @ApiPropertyOptional({ description: 'Promotion evidence progress, capped at three' })
  promotionProgress: number | null;

  @ApiPropertyOptional()
  lastValidatedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

// The controller's return types are DTOs, but the query/command services return raw TypeORM
// entities (no ClassSerializerInterceptor is registered globally — see ArticlesService for the
// same pattern). This mapper is the explicit entity -> DTO boundary so the wire shape actually
// matches what Swagger documents, without dragging in a repo-wide interceptor change.
export function toSourceCandidateResponseDto(
  candidate: SourceCandidate,
): SourceCandidateResponseDto {
  const dto = new SourceCandidateResponseDto();
  dto.id = candidate.id;
  dto.normalizedUrl = candidate.normalizedUrl;
  dto.domain = candidate.domain;
  dto.seedKey = candidate.seedKey;
  dto.origin = candidate.origin;
  dto.technologyInterestId = candidate.technologyInterestId;
  dto.technologyInterestName = candidate.technologyInterest?.name ?? null;
  dto.proposedName = candidate.proposedName;
  dto.relevanceReason = candidate.relevanceReason;
  dto.role = candidate.role;
  dto.eligibleDirections = candidate.eligibleDirections;
  dto.preferredDirection = candidate.preferredDirection;
  dto.status = candidate.status;
  dto.detectedType = candidate.detectedType;
  dto.proposedConfig = candidate.proposedConfig;
  dto.validationError = candidate.validationError;
  dto.rejectionCode = candidate.rejectionCode;
  dto.activatedSourceId = candidate.activatedSourceId;
  dto.activatedSourceStatus = candidate.activatedSource?.status ?? null;
  dto.activatedSourceMaturity = candidate.activatedSource?.maturity ?? null;
  dto.promotionProgress =
    (candidate as SourceCandidate & { promotionProgress?: number | null }).promotionProgress ??
    null;
  dto.lastValidatedAt = candidate.lastValidatedAt;
  dto.createdAt = candidate.createdAt;
  dto.updatedAt = candidate.updatedAt;
  return dto;
}
