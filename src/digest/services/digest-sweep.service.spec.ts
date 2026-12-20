import { DigestType } from '../entities/digest.entity';
import { DigestSweepService } from './digest-sweep.service';

describe('DigestSweepService', () => {
  const digestRepo = { exist: jest.fn().mockResolvedValue(false) };
  const users = { findEligibleForDigestSweep: jest.fn() };
  const queue = { addSendPersonalDigestJob: jest.fn() };
  const service = new DigestSweepService(digestRepo as any, users as any, queue as any);

  beforeEach(() => jest.clearAllMocks());

  afterEach(() => jest.useRealTimers());

  it.each([
    ['Monday', '2026-08-03T07:00:00Z', 'daily:2026-08-03'],
    ['Friday', '2026-08-07T07:00:00Z', 'daily:2026-08-07'],
  ])(
    'schedules daily at 09:00 local on %s with a deterministic local period',
    async (_day, instant, periodKey) => {
      jest.useFakeTimers().setSystemTime(new Date(instant));
      users.findEligibleForDigestSweep.mockResolvedValue([
        {
          id: 'user',
          timezone: 'Europe/Berlin',
          dailyDigestEnabled: true,
          weeklyDigestEnabled: false,
        },
      ]);
      await service.runSweep();
      expect(queue.addSendPersonalDigestJob).toHaveBeenCalledWith(
        'user',
        DigestType.DAILY,
        periodKey,
      );
    },
  );

  it.each([
    ['Saturday', '2026-08-01T07:00:00Z'],
    ['Sunday', '2026-08-02T07:00:00Z'],
  ])('does not schedule the daily digest on %s', async (_day, instant) => {
    jest.useFakeTimers().setSystemTime(new Date(instant));
    users.findEligibleForDigestSweep.mockResolvedValue([
      {
        id: 'sunday-user',
        timezone: 'Europe/Berlin',
        dailyDigestEnabled: true,
        weeklyDigestEnabled: false,
      },
    ]);
    await service.runSweep();
    expect(queue.addSendPersonalDigestJob).not.toHaveBeenCalled();
  });

  it('schedules weekly only Friday at 14:00 local', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-31T12:00:00Z'));
    users.findEligibleForDigestSweep.mockResolvedValue([
      {
        id: 'user',
        timezone: 'Europe/Berlin',
        dailyDigestEnabled: false,
        weeklyDigestEnabled: true,
      },
    ]);
    await service.runSweep();
    expect(queue.addSendPersonalDigestJob).toHaveBeenCalledWith(
      'user',
      DigestType.WEEKLY,
      'weekly:2026-07-31',
    );
  });

  it('does not enqueue an existing local period', async () => {
    digestRepo.exist.mockResolvedValueOnce(true);
    jest.useFakeTimers().setSystemTime(new Date('2026-07-31T12:00:00Z'));
    users.findEligibleForDigestSweep.mockResolvedValue([
      {
        id: 'user',
        timezone: 'Europe/Berlin',
        dailyDigestEnabled: false,
        weeklyDigestEnabled: true,
      },
    ]);
    await service.runSweep();
    expect(queue.addSendPersonalDigestJob).not.toHaveBeenCalled();
  });
});
