import { BadRequestException } from '@nestjs/common';
import { AdminDigestReplayService } from './admin-digest-replay.service';
import { Digest, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestBootstrapService } from './digest-bootstrap.service';
import { QueueService } from '../../queue/services/queue.service';
import { UserQueryService } from '../../users/services/user-query.service';
import { DataSource } from 'typeorm';

type BuildPreview = DigestBootstrapService['buildAdministratorDatedPreview'];
type FindUser = UserQueryService['findById'];
type QueueResend = QueueService['addResendDigestJob'];
type BuildWindow = Parameters<BuildPreview>[5];

interface BuildCall {
  args: Parameters<BuildPreview>;
  window: BuildWindow;
}

describe('AdminDigestReplayService', () => {
  const user = { id: 'user-1', timezone: 'Asia/Tbilisi' };
  const users: { findById: jest.MockedFunction<FindUser> } = {
    findById: jest
      .fn<ReturnType<FindUser>, Parameters<FindUser>>()
      .mockResolvedValue(user as never),
  };
  const bootstrap: { buildAdministratorDatedPreview: jest.MockedFunction<BuildPreview> } = {
    buildAdministratorDatedPreview: jest.fn<ReturnType<BuildPreview>, Parameters<BuildPreview>>(),
  };
  const queue: { addResendDigestJob: jest.MockedFunction<QueueResend> } = {
    addResendDigestJob: jest.fn<ReturnType<QueueResend>, Parameters<QueueResend>>(),
  };
  const digests = { findOne: jest.fn() };
  const dataSource: Pick<DataSource, 'createQueryRunner'> = {
    createQueryRunner: jest.fn(() => ({
      connect: jest.fn().mockResolvedValue(undefined),
      query: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
    })) as unknown as DataSource['createQueryRunner'],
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
    jest.setSystemTime(new Date('2026-12-13T12:00:00+04:00'));
    digests.findOne.mockResolvedValue(null);
    bootstrap.buildAdministratorDatedPreview.mockImplementation((_userId, type, periodKey) =>
      Promise.resolve({
        id: `${type}-${periodKey}`,
        status: DigestStatus.DRAFT,
      } as Digest),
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
    const result = await service.replayWorkweek(
      'user-1',
      '2026-12-11',
      'admin-1',
      'admin@example.com',
    );
    expect(result).toMatchObject({
      friday: '2026-12-11',
      weeklyDigestId: 'weekly-admin-replay:admin-1:weekly:2026-12-11',
    });
    expect(result.dailyDigestIds).toEqual(
      expect.arrayContaining<string>([
        'daily-admin-replay:admin-1:daily:2026-12-07',
        'daily-admin-replay:admin-1:daily:2026-12-11',
      ]),
    );
    expect(bootstrap.buildAdministratorDatedPreview).toHaveBeenCalledTimes(6);
    const calls: BuildCall[] = bootstrap.buildAdministratorDatedPreview.mock.calls.map((args) => ({
      args,
      window: args[5],
    }));
    expect(calls[0].window.periodStart.toISOString()).toBe('2026-12-06T20:00:00.000Z');
    expect(calls[0].window.periodEnd.toISOString()).toBe('2026-12-07T20:00:00.000Z');
    expect(calls[5].args[6]).toBe('2026-12-11');
    expect(calls[5].args[7]).toEqual([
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

  it('triggers one dated Daily preview for the completed local day and sends only once', async () => {
    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({
      accepted: true,
      digestId: 'daily-admin-trigger:admin-1:daily:2026-12-11',
      queued: true,
      reused: false,
    });
    const call = bootstrap.buildAdministratorDatedPreview.mock.calls[0];
    expect(call[1]).toBe(DigestType.DAILY);
    expect(call[3]).toBe('admin-1');
    expect(call[4]).toBe('admin@example.com');
    expect(call[5].periodStart.toISOString()).toBe('2026-12-10T20:00:00.000Z');
    expect(call[5].periodEnd.toISOString()).toBe('2026-12-11T20:00:00.000Z');
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(1);

    digests.findOne.mockResolvedValue({ id: 'existing-daily', status: DigestStatus.SENT });
    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'forged@example.com',
      ),
    ).resolves.toMatchObject({
      accepted: true,
      digestId: 'existing-daily',
      queued: false,
      reused: true,
    });
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(1);
  });

  it('builds exactly one dated Weekly preview from sent Daily history without replaying Daily issues', async () => {
    await expect(
      service.triggerDated(
        'user-1',
        DigestType.WEEKLY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({ accepted: true, queued: true, reused: false });
    expect(bootstrap.buildAdministratorDatedPreview).toHaveBeenCalledTimes(1);
    const call = bootstrap.buildAdministratorDatedPreview.mock.calls[0];
    expect(call[1]).toBe(DigestType.WEEKLY);
    expect(call[5].periodStart.toISOString()).toBe('2026-12-04T10:00:00.000Z');
    expect(call[5].periodEnd.toISOString()).toBe('2026-12-11T10:00:00.000Z');
    expect(call[6]).toBe('2026-12-11');
    expect(call[7]).toBeUndefined();
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(1);
  });

  it('keeps Weekly 14:00 local across DST and preserves 23/25-hour Daily windows', async () => {
    users.findById.mockResolvedValue({ id: 'user-1', timezone: 'Asia/Jerusalem' });
    jest.setSystemTime(new Date('2026-04-01T12:00:00Z'));
    await service.triggerDated(
      'user-1',
      DigestType.WEEKLY,
      '2026-03-27',
      'admin-1',
      'admin@example.com',
    );
    const weeklyWindow = bootstrap.buildAdministratorDatedPreview.mock.calls[0][5];
    expect(weeklyWindow.periodEnd.toISOString()).toBe('2026-03-27T11:00:00.000Z');

    jest.clearAllMocks();
    bootstrap.buildAdministratorDatedPreview.mockResolvedValue({
      id: 'daily-1',
      status: DigestStatus.DRAFT,
    } as Digest);
    await service.triggerDated(
      'user-1',
      DigestType.DAILY,
      '2026-03-27',
      'admin-1',
      'admin@example.com',
    );
    const spring = bootstrap.buildAdministratorDatedPreview.mock.calls[0][5];
    expect(spring.periodStart.toISOString()).toBe('2026-03-26T22:00:00.000Z');
    expect(spring.periodEnd.toISOString()).toBe('2026-03-27T21:00:00.000Z');
    expect(spring.periodEnd.getTime() - spring.periodStart.getTime()).toBe(23 * 60 * 60 * 1000);

    jest.clearAllMocks();
    jest.setSystemTime(new Date('2026-12-13T12:00:00+04:00'));
    await service.triggerDated(
      'user-1',
      DigestType.DAILY,
      '2026-10-25',
      'admin-1',
      'admin@example.com',
    );
    const autumn = bootstrap.buildAdministratorDatedPreview.mock.calls[0][5];
    expect(autumn.periodEnd.getTime() - autumn.periodStart.getTime()).toBe(25 * 60 * 60 * 1000);
  });

  it.each(['2026-12-32', '2026-02-29', '2026-99-11'])(
    'rejects invalid dated trigger %s before building a digest',
    async (date) => {
      await expect(
        service.triggerDated('user-1', DigestType.DAILY, date, 'admin-1', 'admin@example.com'),
      ).rejects.toThrow(BadRequestException);
      expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
    },
  );

  it('rejects a dated Weekly trigger that is not Friday', async () => {
    await expect(
      service.triggerDated(
        'user-1',
        DigestType.WEEKLY,
        '2026-12-10',
        'admin-1',
        'admin@example.com',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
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
    digests.findOne.mockImplementation(({ where }: { where: { type: DigestType } }) =>
      where.type === DigestType.DAILY
        ? Promise.resolve({ id: `existing-${where.periodKey}`, status: DigestStatus.SENT })
        : Promise.resolve({ id: 'existing-weekly', status: DigestStatus.SENT }),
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
    digests.findOne.mockImplementation(({ where }: { where: { type: DigestType } }) =>
      where.type === DigestType.DAILY
        ? Promise.resolve({ id: `draft-${where.periodKey}`, status: DigestStatus.DRAFT })
        : Promise.resolve({
            id: 'draft-weekly',
            status: DigestStatus.FAILED,
            htmlBody: '<p>assembled</p>',
            textBody: 'assembled',
          }),
    );
    await service.replayWorkweek('user-1', '2026-12-11', 'admin-1', 'admin@example.com');
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
    expect(queue.addResendDigestJob).toHaveBeenCalledTimes(6);
  });

  it('does not requeue a persisted failed build with no deliverable snapshot', async () => {
    digests.findOne.mockResolvedValue({
      id: 'failed-build',
      status: DigestStatus.FAILED,
      htmlBody: '',
      textBody: '',
      buildDebug: { error: 'provider failure' },
    } as Digest);

    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({
      accepted: false,
      digestId: 'failed-build',
      queued: false,
      reused: true,
    });
    expect(queue.addResendDigestJob).not.toHaveBeenCalled();
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
  });

  it('does not accept or queue a reused FAILED snapshot with valid rendered bodies', async () => {
    digests.findOne.mockResolvedValue({
      id: 'failed-rendered',
      status: DigestStatus.FAILED,
      htmlBody: '<p>rendered</p>',
      textBody: 'rendered',
      buildDebug: null,
    } as Digest);

    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({
      accepted: false,
      digestId: 'failed-rendered',
      queued: false,
      reused: true,
    });
    expect(queue.addResendDigestJob).not.toHaveBeenCalled();
    expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
  });

  it.each([null, '', 'Not/AZone'])(
    'rejects a missing or invalid selected-user timezone (%s) before building or queueing',
    async (timezone) => {
      users.findById.mockResolvedValue({ id: 'user-1', timezone } as never);

      await expect(
        service.triggerDated(
          'user-1',
          DigestType.DAILY,
          '2026-12-11',
          'admin-1',
          'admin@example.com',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(bootstrap.buildAdministratorDatedPreview).not.toHaveBeenCalled();
      expect(queue.addResendDigestJob).not.toHaveBeenCalled();
    },
  );

  it('accepts a valid UTC timezone without falling back to server time', async () => {
    users.findById.mockResolvedValue({ id: 'user-1', timezone: 'UTC' } as never);

    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({ accepted: true, queued: true });
    const window = bootstrap.buildAdministratorDatedPreview.mock.calls[0][5];
    expect(window.periodStart.toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(window.periodEnd.toISOString()).toBe('2026-12-12T00:00:00.000Z');
  });

  it('accepts and queues an empty administrator preview when the body rendered successfully', async () => {
    bootstrap.buildAdministratorDatedPreview.mockResolvedValue({
      id: 'empty-rendered',
      status: DigestStatus.DRAFT,
      htmlBody: '<p>No matching publications.</p>',
      textBody: 'No matching publications.',
      items: [],
    } as Digest);

    await expect(
      service.triggerDated(
        'user-1',
        DigestType.DAILY,
        '2026-12-11',
        'admin-1',
        'admin@example.com',
      ),
    ).resolves.toMatchObject({ accepted: true, queued: true, digestId: 'empty-rendered' });
    expect(queue.addResendDigestJob).toHaveBeenCalledWith('empty-rendered');
  });
});
