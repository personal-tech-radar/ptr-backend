import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsTimeZone,
  IsBoolean,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

const strictBoolean = ({ obj, key }: TransformFnParams): unknown => {
  const raw = (obj as Record<string, unknown>)[key];
  return raw;
};

export const GITHUB_PROFILE_URL_PATTERN =
  /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/?$/;

export class UpdateProfileDto {
  @ApiPropertyOptional({ description: 'Display name', example: 'Jane Doe', maxLength: 255 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(255)
  @Transform(({ value }: { value: string }) => value?.trim())
  displayName?: string;

  @ApiPropertyOptional({ description: 'IANA timezone string', example: 'Europe/Berlin' })
  @IsOptional()
  @IsTimeZone()
  @Transform(({ value }: { value: string }) => value?.trim())
  timezone?: string;

  @ApiPropertyOptional({
    description: 'HTTPS github.com profile URL. Pass null to clear it.',
    example: 'https://github.com/janedoe',
    nullable: true,
  })
  @IsOptional()
  @IsUrl()
  @Matches(GITHUB_PROFILE_URL_PATTERN, {
    message: 'githubUrl must be an HTTPS github.com profile URL',
  })
  // Preserve explicit null so clients can clear the field.
  @Transform(({ value }: { value: string | null }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  githubUrl?: string | null;

  @ApiPropertyOptional({
    description: 'Whether scheduled digest emails are enabled.',
    default: true,
  })
  @ValidateIf((_object, value) => value !== undefined)
  @Transform(strictBoolean)
  @IsBoolean()
  digestSubscribed?: boolean;

}
