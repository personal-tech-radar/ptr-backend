import { DigestDirection } from '../../digest/entities/digest-item.entity';
import { SourceCandidateStatus } from '../../sources/entities/source-candidate.entity';
import { SourceMaturity, SourceStatus } from '../../sources/entities/source.entity';
import { AdminDashboardService } from './admin-dashboard.service';

describe('AdminDashboardService', () => {
  const count = jest.fn();
  const digestRows = jest.fn();
  const repo = () => ({ count });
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

  beforeEach(() => {
    jest.clearAllMocks();
    count
      .mockResolvedValueOnce(4) // users
      .mockResolvedValueOnce(10) // source total
      .mockResolvedValueOnce(6) // candidate total
      .mockResolvedValueOnce(100) // articles
      .mockResolvedValueOnce(8) // sent digests
      .mockResolvedValueOnce(7) // active sources
      .mockResolvedValueOnce(2) // candidate maturity
      .mockResolvedValueOnce(1) // degraded
      .mockResolvedValueOnce(0) // disabled
      .mockResolvedValueOnce(2) // pending candidates
      .mockResolvedValueOnce(2) // verified candidates
      .mockResolvedValueOnce(1) // rejected candidates
      .mockResolvedValueOnce(1); // active candidates
    digestRows.mockResolvedValue([
      { direction: DigestDirection.DISCOVER, count: '12' },
      { direction: DigestDirection.PROTECT, count: '5' },
    ]);
  });

  it('returns separate source/candidate metrics and Discover/Protect aggregates', async () => {
    const service = new AdminDashboardService(
      repo() as any,
      repo() as any,
      repo() as any,
      repo() as any,
      repo() as any,
      digestItems as any,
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
      sourceMetrics: { total: 7, active: 2, candidate: 1, degraded: 0, disabled: 2 },
      candidateMetrics: {
        total: 2,
        pending: 1,
        verified: 1,
        rejected: undefined,
        active: undefined,
      },
    });
    expect(digestItems.createQueryBuilder).toHaveBeenCalled();
    expect(count).toHaveBeenCalledWith({ where: { status: SourceStatus.ACTIVE } });
    expect(count).toHaveBeenCalledWith({ where: { maturity: SourceMaturity.CANDIDATE } });
    expect(count).toHaveBeenCalledWith({ where: { status: SourceCandidateStatus.PENDING } });
  });
});
