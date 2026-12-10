import { ApiProperty } from '@nestjs/swagger';

export class AdminDashboardDirectionMetricsDto {
  @ApiProperty({ example: 148 }) discover: number;
  @ApiProperty({ example: 72 }) protect: number;
}

export class AdminDashboardSourceMetricsDto {
  @ApiProperty({ example: 386 }) total: number;
  @ApiProperty({ example: 340 }) active: number;
  @ApiProperty({ example: 32 }) candidate: number;
  @ApiProperty({ example: 10 }) degraded: number;
  @ApiProperty({ example: 4 }) disabled: number;
}

export class AdminDashboardCandidateMetricsDto {
  @ApiProperty({ example: 42 }) total: number;
  @ApiProperty({ example: 12 }) pending: number;
  @ApiProperty({ example: 20 }) verified: number;
  @ApiProperty({ example: 8 }) rejected: number;
  @ApiProperty({ example: 2 }) active: number;
}

export class AdminDashboardOverviewDto {
  @ApiProperty({ example: 12 }) users: number;
  @ApiProperty({ example: 386 }) sources: number;
  @ApiProperty({ example: 42 }) sourceCandidates: number;
  @ApiProperty({ example: 1200 }) articles: number;
  @ApiProperty({ example: 42 }) digests: number;
  @ApiProperty({ example: 3 }) failedJobs: number;
  @ApiProperty({ type: AdminDashboardDirectionMetricsDto })
  directions: AdminDashboardDirectionMetricsDto;
  @ApiProperty({ type: AdminDashboardSourceMetricsDto })
  sourceMetrics: AdminDashboardSourceMetricsDto;
  @ApiProperty({ type: AdminDashboardCandidateMetricsDto })
  candidateMetrics: AdminDashboardCandidateMetricsDto;
  @ApiProperty({ example: '2026-11-23T10:00:00.000Z' }) generatedAt: string;
}
