import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDefined,
  IsEnum,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export enum AdminBulkSelection {
  ALL = 'all',
  SELECTED = 'selected',
}

export class AdminBulkSelectionDto {
  @ApiProperty({ enum: AdminBulkSelection })
  @IsEnum(AdminBulkSelection)
  selection: AdminBulkSelection;

  @ApiPropertyOptional({ type: [String], minItems: 1, maxItems: 500 })
  @ValidateIf((dto: AdminBulkSelectionDto) => dto.selection === AdminBulkSelection.SELECTED)
  @IsDefined()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  ids?: string[];
}

export interface AdminBulkEnqueueDetail {
  id: string;
  outcome: 'skipped' | 'failed';
  reason: string;
}

export class AdminBulkEnqueueResponseDto {
  @ApiProperty({ enum: AdminBulkSelection })
  selection: AdminBulkSelection;
  @ApiProperty() matched: number;
  @ApiProperty() accepted: number;
  @ApiProperty() alreadyQueued: number;
  @ApiProperty() skipped: number;
  @ApiProperty() failed: number;
  @ApiProperty({ type: [Object], maxItems: 100 }) details: AdminBulkEnqueueDetail[];
  @ApiProperty() detailsTruncated: boolean;
}
