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

export class AdminDashboardSourceTypeMetricsDto {
  @ApiProperty({ example: 120 }) rss: number;
  @ApiProperty({ example: 40 }) atom: number;
  @ApiProperty({ example: 18 }) web: number;
}

export class AdminDashboardUserMetricsDto {
  @ApiProperty({ example: 8 }) registered: number;
  @ApiProperty({ example: 6 }) verified: number;
  @ApiProperty({ example: 5 }) onboarded: number;
  @ApiProperty({ example: 4 }) dau: number;
  @ApiProperty({ example: 7 }) wau: number;
  @ApiProperty({ example: 9 }) mau: number;
}

export class AdminDashboardArticleMetricsDto {
  @ApiProperty({ example: 120 }) discovered: number;
  @ApiProperty({ example: 90 }) analyzed: number;
  @ApiProperty({ example: 4 }) failed: number;
  @ApiProperty({ example: 26 }) pending: number;
}

export class AdminDashboardDigestMetricsDto {
  @ApiProperty({ example: 20 }) sent: number;
  @ApiProperty({ example: 2 }) failed: number;
  @ApiProperty({ example: 1 }) skipped: number;
  @ApiProperty({ type: AdminDashboardDirectionMetricsDto })
  directions: AdminDashboardDirectionMetricsDto;
}

export class AdminDashboardSignalMetricsDto {
  @ApiProperty({ example: 30 }) opens: number;
  @ApiProperty({ example: 12 }) saves: number;
  @ApiProperty({ example: 8 }) useful: number;
  @ApiProperty({ example: 3 }) notUseful: number;
}

export class AdminDashboardPeriodMetricsDto {
  @ApiProperty({ type: AdminDashboardUserMetricsDto }) users: AdminDashboardUserMetricsDto;
  @ApiProperty({ type: AdminDashboardSourceMetricsDto }) sources: AdminDashboardSourceMetricsDto;
  @ApiProperty({ type: AdminDashboardCandidateMetricsDto })
  candidates: AdminDashboardCandidateMetricsDto;
  @ApiProperty({ type: AdminDashboardSourceTypeMetricsDto })
  sourceTypes: AdminDashboardSourceTypeMetricsDto;
  @ApiProperty({ type: AdminDashboardArticleMetricsDto }) articles: AdminDashboardArticleMetricsDto;
  @ApiProperty({ type: AdminDashboardDigestMetricsDto }) digests: AdminDashboardDigestMetricsDto;
  @ApiProperty({ type: AdminDashboardSignalMetricsDto }) signals: AdminDashboardSignalMetricsDto;
}

export class AdminDashboardBackendHealthDto {
  @ApiProperty({ example: 'ok' }) status: 'ok';
  @ApiProperty({ example: 12345 }) uptimeSeconds: number;
}

export class AdminDashboardOverviewDto {
  @ApiProperty({ example: '24h', required: false })
  selectedPeriod?: 'allTime' | '24h' | '7d' | '30d';
  @ApiProperty({ example: 12 }) users: number;
  @ApiProperty({ example: 386 }) sources: number;
  @ApiProperty({ example: 42 }) sourceCandidates: number;
  @ApiProperty({ example: 1200 }) articles: number;
  @ApiProperty({ example: 42 }) digests: number;
  @ApiProperty({ example: 3 }) failedJobs: number;
  @ApiProperty({ type: AdminDashboardBackendHealthDto })
  backendHealth: AdminDashboardBackendHealthDto;
  @ApiProperty({ description: 'Live BullMQ queue state counts' })
  queueHealth: Record<string, Record<string, number>>;
  @ApiProperty({ type: AdminDashboardDirectionMetricsDto })
  directions: AdminDashboardDirectionMetricsDto;
  @ApiProperty({ type: AdminDashboardSourceMetricsDto })
  sourceMetrics: AdminDashboardSourceMetricsDto;
  @ApiProperty({ type: AdminDashboardCandidateMetricsDto })
  candidateMetrics: AdminDashboardCandidateMetricsDto;
  @ApiProperty({ type: AdminDashboardPeriodMetricsDto }) allTime: AdminDashboardPeriodMetricsDto;
  @ApiProperty({ type: AdminDashboardPeriodMetricsDto }) last24h: AdminDashboardPeriodMetricsDto;
  @ApiProperty({ type: AdminDashboardPeriodMetricsDto }) last7d: AdminDashboardPeriodMetricsDto;
  @ApiProperty({ type: AdminDashboardPeriodMetricsDto }) last30d: AdminDashboardPeriodMetricsDto;
  @ApiProperty({ example: '2026-11-23T10:00:00.000Z' }) generatedAt: string;
}
