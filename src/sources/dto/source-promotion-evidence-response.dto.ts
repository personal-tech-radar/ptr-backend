import { ApiProperty } from '@nestjs/swagger';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { SourceEvidenceProvenance } from '../entities/source-promotion-evidence.entity';

export class SourcePromotionEvidenceResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() sourceId: string;
  @ApiProperty() sourceName: string;
  @ApiProperty() articleId: string;
  @ApiProperty() articleTitle: string;
  @ApiProperty() digestId: string;
  @ApiProperty() digestPeriodKey: string;
  @ApiProperty({ enum: SourceEvidenceProvenance }) provenance: SourceEvidenceProvenance;
  @ApiProperty() firstSuccessAt: Date;
  @ApiProperty({ description: 'Distinct successful Daily evidence count for the source' })
  evidenceCount: number;
  @ApiProperty({ description: 'Promotion progress capped at three' }) promotionProgress: number;
}

export class PaginatedSourcePromotionEvidenceResponseDto extends PaginatedResponseDto<SourcePromotionEvidenceResponseDto> {
  @ApiProperty({ type: [SourcePromotionEvidenceResponseDto] })
  declare data: SourcePromotionEvidenceResponseDto[];
}
