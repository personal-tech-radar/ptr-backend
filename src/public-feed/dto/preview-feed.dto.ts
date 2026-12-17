import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsOptional,
  IsUUID,
  Matches,
} from 'class-validator';

export class PreviewFeedDto {
  @ApiPropertyOptional({
    description:
      'Existing technology/interest ids to preview against. The preview is empty when no ids are ' +
      'selected, and otherwise includes only articles linked to at least one selected id.',
    type: [String],
    example: ['123e4567-e89b-12d3-a456-426614174000'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  technologyInterestIds?: string[];

  @ApiPropertyOptional({
    description: 'Earliest publication date (inclusive), YYYY-MM-DD, interpreted in UTC.',
    example: '2026-08-01',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true, strictSeparator: true })
  dateFrom?: string;

  @ApiPropertyOptional({
    description: 'Latest publication date (inclusive), YYYY-MM-DD, interpreted in UTC.',
    example: '2026-08-14',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true, strictSeparator: true })
  dateTo?: string;

  @ApiPropertyOptional({
    description: 'Select the newest eligible UTC publication day before applying direction caps.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  latestAvailableDay?: boolean;
}
