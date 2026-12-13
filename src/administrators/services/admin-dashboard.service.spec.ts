import { DigestDirection } from '../../digest/entities/digest-item.entity';
import { SourceMaturity, SourceStatus } from '../../sources/entities/source.entity';
import { AdminDashboardService } from './admin-dashboard.service';

describe('AdminDashboardService', () => {
  const repository = (total: number, byStatus: Record<string, number> = {}) => ({
    count: jest.fn(async (options?: { where?: Record<string, string> }) => {
      if (!options?.where) return total;
      const value = Object.values(options.where)[0];
      return byStatus[value] ?? 0;
    }),
  });
  const digestRows = jest.fn().mockResolvedValue([
    { direction: DigestDirection.DISCOVER, count: '12' },
    { direction: DigestDirection.PROTECT, count: '5' },
  ]);
  const digestItems = {
    createQueryBuilder: jest.fn(() => ({
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getRawMany: digestRows,
    })),
  };
  const sqlCalls: string[] = [];
  const metrics = {
    registered: 4,
    verified: 3,
    onboarded: 2,
    dau: 1,
    wau: 2,
    mau: 3,
    sources: 10,
    active_sources: 7,
    candidate_sources: 2,
    degraded_sources: 1,
    disabled_sources: 0,
    rss_sources: 5,
    atom_sources: 3,
    web_sources: 2,
    candidates: 6,
    pending_candidates: 2,
    verified_candidates: 2,
    rejected_candidates: 1,
    active_candidates: 1,
    discovered_articles: 100,
    analyzed_articles: 80,
    failed_articles: 2,
    pending_articles: 18,
    sent_digests: 8,
    failed_digests: 1,
    skipped_digests: 0,
    discover_items: 12,
    protect_items: 5,
    opens: 4,
    saves: 2,
    useful: 1,
    not_useful: 1,
  };

  it('returns inventory, separate source/candidate metrics, periods and directions', async () => {
    const service = new AdminDashboardService(
      repository(4) as any,
      repository(10, {
        [SourceStatus.ACTIVE]: 7,
        [SourceStatus.DEGRADED]: 1,
        [SourceStatus.DISABLED]: 0,
        [SourceMaturity.CANDIDATE]: 2,
      }) as any,
      repository(6, { pending: 2, verified: 2, rejected: 1, active: 1 }) as any,
      repository(8) as any,
      digestItems as any,
      {
        query: jest.fn(async (sql: string) => {
          sqlCalls.push(sql);
          return sql.includes('FROM articles WHERE') ? [metrics] : [{ count: '100' }];
        }),
      } as any,
      { summarizeQueues: jest.fn().mockResolvedValue({ digest: { failed: 2 } }) } as any,
    );
    await expect(service.overview()).resolves.toMatchObject({
      users: 4,
      sources: 10,
      sourceCandidates: 6,
      articles: 100,
      digests: 8,
      failedJobs: 2,
      directions: { discover: 12, protect: 5 },
      sourceMetrics: { total: 10, active: 7, candidate: 2, degraded: 1, disabled: 0 },
      candidateMetrics: { total: 6, pending: 2, verified: 2, rejected: 1, active: 1 },
      last24h: { users: { registered: 4 }, articles: { discovered: 100 } },
    });
    expect(
      sqlCalls.some((sql) => sql.includes('\"createdAt\"') && sql.includes('\"emailVerifiedAt\"')),
    ).toBe(true);
    expect(sqlCalls.join('\n')).not.toMatch(
      /created_at|email_verified_at|user_id|opened_at|full_analysis_at|digest_id/,
    );
    expect(sqlCalls).toContainEqual(
      expect.stringContaining('COUNT(*) FROM user_article_openings WHERE TRUE'),
    );
    const last24hSql = sqlCalls.find((sql) => sql.includes('NOW() - $1::interval')) ?? '';
    expect(last24hSql).toContain("COUNT(*) FROM sources WHERE TRUE AND status = 'active'");
    expect(last24hSql).not.toContain('sources WHERE "createdAt" >= NOW() - $1::interval');
    expect(sqlCalls.join('\n')).not.toContain(
      '(SELECT COUNT(*) FROM user_article_openings WHERE "openedAt" >= NOW() - INTERVAL \'30 days\')',
    );
  });
});
