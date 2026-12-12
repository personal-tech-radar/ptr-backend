import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { SourceDirection, SourceRole, SourceType } from '../entities/source.entity';
import { WebConfigDto } from './web-config.dto';

export class CreateSourceDto {
  @ApiProperty({ example: 'Cloudflare Blog' })
  @IsString()
  name: string;

  @ApiProperty({ example: 'https://blog.cloudflare.com/rss/' })
  @IsUrl()
  url: string;

  @ApiProperty({ enum: SourceType })
  @IsEnum(SourceType)
  type: SourceType;

  @ApiPropertyOptional({ enum: SourceRole, default: SourceRole.EDITORIAL })
  @IsEnum(SourceRole)
  @IsOptional()
  role?: SourceRole;

  @ApiPropertyOptional({ enum: SourceDirection, isArray: true })
  @IsEnum(SourceDirection, { each: true })
  @IsOptional()
  eligibleDirections?: SourceDirection[];

  @ApiPropertyOptional({ enum: SourceDirection, nullable: true })
  @IsEnum(SourceDirection)
  @IsOptional()
  preferredDirection?: SourceDirection | null;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @ApiPropertyOptional({ default: 50, minimum: 0, maximum: 100 })
  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  trustScore?: number;

  @ApiPropertyOptional({
    description:
      'Web source discovery/extraction configuration, used only when type is "web". ' +
      "Optional: when omitted for a web source, the source's own `url` is used as the " +
      'sole entry point for discovery.',
    type: WebConfigDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => WebConfigDto)
  webConfig?: WebConfigDto;
}
