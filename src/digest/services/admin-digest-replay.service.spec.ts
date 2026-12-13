import { BadRequestException } from '@nestjs/common';
import { AdminDigestReplayService } from './admin-digest-replay.service';
import { DigestStatus, DigestType } from '../entities/digest.entity';

describe('AdminDigestReplayService', () => {
  const user = { id: 'user-1', timezone: 'Asia/Tbilisi' };
  const users = { findById: jest.fn().mockResolvedValue(user) };
  const bootstrap = { buildAdministratorDatedPreview: jest.fn() };
  const queue = { addResendDigestJob: jest.fn() };
  const digests = { findOne: jest.fn().mockResolvedValue(null) };
  const dataSource = {
    createQueryRunner: jest.fn(() => ({
      connect: jest.fn(),
      query: jest.fn(),
      release: jest.fn(),
    })),
  };
  let service: AdminDigestReplayService;

  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-13T12:00:00+04:00'));
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    bootstrap.buildAdministratorDatedPreview.mockImplementation(
      async (_userId: string, type: DigestType, periodKey: string) => ({
        id: `${type}-${periodKey}`,
        status: DigestStatus.DRAFT,
      }),
    );
    service = new AdminDigestReplayService(
      users as never,
      bootstrap as never,
      queue as never,
      digests as never,
      dataSource as never,
    );
  });

  it('builds exact Mon-Fri previews and a weekly snapshot from their ids', async () => {
    await expect(
      service.replayWorkweek('user-1', '2026-12-11', 'admin-1', 'admin@example.com'),
    ).resolves.toMatchObject({
      friday: '2026-12-11',
      dailyDigestIds: expect.arrayContaining([
        'daily-admin-replay:admin-1:daily:2026-12-07',
        'daily-admin-replay:admin-1:daily:2026-12-11',
      ]),
      weeklyDigestId: 'weekly-admin-replay:admin-1:weekly:2026-12-11',
    });
    expect(bootstrap.buildAdministratorDatedPreview).toHaveBeenCalledTimes(6);
    const calls = bootstrap.buildAdministratorDatedPreview.mock.calls;
    expect(calls[0][5].periodStart.toISOString()).toBe('2026-12-06T20:00:00.000Z');
    expect(calls[0][5].periodEnd.toISOString()).toBe('2026-12-07T20:00:00.000Z');
    expect(calls[5][6]).toBe('2026-12-11');
    expect(calls[5][7]).toEqual([
      'daily-admin-replay:admin-1:daily:2026-12-07',
      'daily-admin-replay:admin-1:daily:2026-12-08',
      'daily-admin-replay:admin-1:daily:2026-12-09',
      'daily-admin-replay:admin-1:daily:2026-12-10',
      'daily-admin-replay:admin-1:daily:2026-12-11',
    ]);
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(6);
    expect(dataSource.createQueryRunner).toHaveBeenCalledWith();
  });

  it('replays one completed local day and rejects current or future dates', async () => {
    await expect(
      service.replayDaily('user-1', '2026-12-11', 'admin-1', 'admin@example.com'),
    ).resolves.toEqual({
      accepted: true,
      date: '2026-12-11',
      digestId: 'daily-admin-replay:admin-1:daily:2026-12-11',
    });
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(1);
    await expect(
      service.replayDaily('user-1', '2027-01-01', 'admin-1', 'admin@example.com'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.replayDaily('user-1', '2026-12-14', 'admin-1', 'admin@example.com'),
    ).rejects.toThrow(BadRequestException);
  });

  it.each(['2026-12-10', '2026-02-29', '2026-99-11'])(
    'rejects non-Friday or invalid date %s',
    async (friday) => {
      await expect(
        service.replayWorkweek('user-1', friday, 'admin-1', 'admin@example.com'),
      ).rejects.toThrow(BadRequestException);
      expect(users.findById).not.toHaveBeenCalled();
    },
  );

  it('does not queue or rebuild an existing replay', async () => {
    digests.findOne.mockImplementation(async ({ where }: { where: { type: DigestType } }) =>
      where.type === DigestType.DAILY
        ? { id: `existing-${where.periodKey}`, status: DigestStatus.SENT }
        : { id: 'existing-weekly', status: DigestStatus.SENT },
    );
    await expect(
      service.replayWorkweek('user-1', '2026-12-11', 'admin-1', 'admin@example.com'),
    ).resolves.toEqual({
      accepted: true,
      friday: '2026-12-11',
      dailyDigestIds: [
        'existing-admin-replay:admin-1:daily:2026-12-07',
        'existing-admin-replay:admin-1:daily:2026-12-08',
        'existing-admin-replay:admin-1:daily:2026-12-09',
        'existing-admin-replay:admin-1:daily:2026-12-10',
        'existing-admin-replay:admin-1:daily:2026-12-11',
      ],
      weeklyDigestId: 'existing-weekly',
    });
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
    expect(queue.addResendDigestJob).not.toHaveBeenCalled();
  });

  it('requeues unsent existing workweek previews without rebuilding them', async () => {
    digests.findOne.mockImplementation(async ({ where }: { where: { type: DigestType } }) =>
      where.type === DigestType.DAILY
        ? { id: `draft-${where.periodKey}`, status: DigestStatus.DRAFT }
        : { id: 'draft-weekly', status: DigestStatus.FAILED },
    );
    await service.replayWorkweek('user-1', '2026-12-11', 'admin-1', 'admin@example.com');
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(6);
  });
});
