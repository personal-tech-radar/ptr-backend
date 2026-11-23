import { ApiProperty } from '@nestjs/swagger';

export class AdminDashboardOverviewDto {
  @ApiProperty({ example: 12 }) users: number;
  @ApiProperty({ example: 386 }) sources: number;
  @ApiProperty({ example: 1200 }) articles: number;
  @ApiProperty({ example: 42 }) digests: number;
  @ApiProperty({ example: 3 }) failedJobs: number;
  @ApiProperty({ example: '2026-11-23T10:00:00.000Z' }) generatedAt: string;
}
