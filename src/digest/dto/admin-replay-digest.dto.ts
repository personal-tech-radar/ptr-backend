import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';

export class AdminReplayDigestDto {
  @ApiProperty({ description: 'User whose profile is used to select publications' })
  @IsUUID()
  userId: string;

  @ApiProperty({ example: '2026-12-11', description: 'Friday ending the requested workweek' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  friday: string;
}

export class AdminReplayDailyDigestDto {
  @ApiProperty({ description: 'User whose profile is used to select publications' })
  @IsUUID()
  userId: string;

  @ApiProperty({ example: '2026-12-10', description: 'Local calendar day to preview' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;
}
