import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUUID, Matches } from 'class-validator';

export class AdminSendDailyDigestDto {
  @ApiProperty({ description: 'The single eligible user who will receive the digest' })
  @IsUUID()
  userId: string;

  @ApiProperty({ example: 'daily:2026-12-10' })
  @Matches(/^daily:\d{4}-\d{2}-\d{2}$/)
  periodKey: string;
}

export class AdminSendDailyRevisionDigestDto extends AdminSendDailyDigestDto {
  @ApiProperty({
    required: false,
    description: 'Build and persist the revision for inspection without sending email',
  })
  @IsOptional()
  @IsBoolean()
  previewOnly?: boolean;
}
