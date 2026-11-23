import { ApiProperty } from '@nestjs/swagger';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { SourceEvidenceProvenance } from '../entities/source-promotion-evidence.entity';
import { SourceDiscoveryOrigin } from '../entities/source-candidate.entity';

export class SourceCoverageResponseDto {
  @ApiProperty({ description: 'Technology or interest ID' })
  technologyInterestId: string;

  @ApiProperty({ description: 'Canonical technology or interest name' })
  name: string;

  @ApiProperty({ enum: TechnologyInterestKind, description: 'Taxonomy discriminator' })
  kind: TechnologyInterestKind;

  @ApiProperty({ description: 'Content stream ID', nullable: true })
  streamId: string | null;

  @ApiProperty({ description: 'Stable content stream key', nullable: true })
  streamKey: string | null;

  @ApiProperty({ description: 'Number of associated active sources' })
  activeSources: number;

  @ApiProperty({ description: 'Number of associated degraded sources' })
  degradedSources: number;

  @ApiProperty({ description: 'Number of associated disabled sources' })
  disabledSources: number;

  @ApiProperty({ description: 'Number of distinct source-taxonomy observations' })
  observationCount: number;

  @ApiProperty({ enum: SourceDiscoveryOrigin, nullable: true })
  origin: SourceDiscoveryOrigin | null;

  @ApiProperty({ nullable: true, description: 'Earliest discovery time for this coverage row' })
  discoveredAt: Date | null;

  @ApiProperty({ enum: SourceEvidenceProvenance, nullable: true })
  provenance: SourceEvidenceProvenance | null;
}

export class PaginatedSourceCoverageResponseDto extends PaginatedResponseDto<SourceCoverageResponseDto> {
  @ApiProperty({ type: [SourceCoverageResponseDto] })
  declare data: SourceCoverageResponseDto[];
}
