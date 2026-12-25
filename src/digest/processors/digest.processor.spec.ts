// jsdom/@mozilla/readability are mocked at the module boundary, same as
// digest-bootstrap.service.spec.ts: jsdom v29's dependency tree is ESM-only several levels deep
// and isn't loadable under this project's Jest/ts-jest setup (pre-existing test-infra gap).
// DigestProcessor reaches jsdom transitively (via DigestBootstrapService's real import chain,
// used here purely as a DI token type), never calls it directly.
jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));

import { DigestProcessor } from './digest.processor';
import { DigestType } from '../entities/digest.entity';

describe('DigestProcessor', () => {
  let processor: DigestProcessor;

  const mockDigestSweepService = { runSweep: jest.fn() };
  const mockDigestBootstrapService = {
    buildDailyDigest: jest.fn(),
    buildWeeklyDigest: jest.fn(),
  };
  const mockDigestQueryService = {
    findByIdWithItems: jest.fn(),
    markSent: jest.fn(),
    markFailed: jest.fn(),
  };
  const mockUserQueryService = { findById: jest.fn() };
  const mockMailService = { sendDigest: jest.fn() };
  const mockMetricsService = { increment: jest.fn(), observeQueueLag: jest.fn() };

  const user = { id: 'user-1', email: 'user@example.com', timezone: 'UTC' };
  const digest = { id: 'digest-1', subject: 'Subject' };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-08-03T12:00:00Z'));
    mockUserQueryService.findById.mockResolvedValue(user);
    mockMailService.sendDigest.mockResolvedValue(undefined);

    processor = new DigestProcessor(
      mockDigestSweepService as any,
      mockDigestBootstrapService as any,
      mockDigestQueryService as any,
      mockUserQueryService as any,
      mockMailService as any,
      mockMetricsService as any,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('runs the sweep for a digest-sweep job', async () => {
    await processor.process({ name: 'digest-sweep', data: {} } as any);

    expect(mockDigestSweepService.runSweep).toHaveBeenCalledTimes(1);
  });

  it('builds the daily digest, sends it, and marks it sent for a send-personal-digest daily job', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue(digest);

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
    } as any);

    expect(mockDigestBootstrapService.buildDailyDigest).toHaveBeenCalledWith(
      'user-1',
      'daily:2026-08-03',
    );
    expect(mockMailService.sendDigest).toHaveBeenCalledWith(digest, user.email);
    expect(mockDigestQueryService.markSent).toHaveBeenCalledWith('digest-1', user.email);
  });

  it('sends exactly one email when scheduled Weekly assembly recovers', async () => {
    jest.setSystemTime(new Date('2026-08-07T12:00:00Z'));
    mockDigestBootstrapService.buildWeeklyDigest.mockResolvedValue(digest);

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.WEEKLY, periodKey: 'weekly:2026-08-07' },
    } as any);

    expect(mockDigestBootstrapService.buildWeeklyDigest).toHaveBeenCalledWith(
      'user-1',
      'weekly:2026-08-07',
    );
    expect(mockMailService.sendDigest).toHaveBeenCalledWith(digest, user.email);
    expect(mockMailService.sendDigest).toHaveBeenCalledTimes(1);
    expect(mockDigestQueryService.markSent).toHaveBeenCalledTimes(1);
  });

  it('sends zero emails when scheduled Weekly assembly is exhausted', async () => {
    jest.setSystemTime(new Date('2026-08-07T12:00:00Z'));
    mockDigestBootstrapService.buildWeeklyDigest.mockRejectedValue(new Error('provider failure'));

    await expect(
      processor.process({
        name: 'send-personal-digest',
        data: { userId: 'user-1', type: DigestType.WEEKLY, periodKey: 'weekly:2026-08-07' },
      } as any),
    ).rejects.toThrow('provider failure');

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockDigestQueryService.markSent).not.toHaveBeenCalled();
  });

  it('finalizes an unsubscribed queued Daily job without building or sending', async () => {
    mockUserQueryService.findById.mockResolvedValue({ ...user, digestSubscribed: false });

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
    } as any);

    expect(mockDigestBootstrapService.buildDailyDigest).not.toHaveBeenCalled();
    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
  });

  it('skips a queued weekend Daily before building and records a valid negative outcome', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-02T09:00:00Z'));
    mockUserQueryService.findById.mockResolvedValue({
      ...user,
      timezone: 'UTC',
      digestSubscribed: true,
    });

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-02' },
    } as any);

    expect(mockDigestBootstrapService.buildDailyDigest).not.toHaveBeenCalled();
    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockMetricsService.increment).toHaveBeenCalledWith('digests_total', {
      outcome: 'skipped_off_schedule',
      type: DigestType.DAILY,
    });
  });

  it.each([
    [undefined, 'missing period key'],
    ['weekly:2026-08-03', 'wrong type prefix'],
    ['daily:2026-02-30', 'invalid calendar date'],
  ])('skips a scheduled Daily with %s (%s)', async (periodKey) => {
    mockUserQueryService.findById.mockResolvedValue({ ...user, digestSubscribed: true });

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey },
    } as any);

    expect(mockDigestBootstrapService.buildDailyDigest).not.toHaveBeenCalled();
    expect(mockMetricsService.increment).toHaveBeenCalledWith('digests_total', {
      outcome: 'skipped_off_schedule',
      type: DigestType.DAILY,
    });
  });

  it('blocks a job that crosses midnight during assembly before mailing', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockImplementation(async () => {
      jest.setSystemTime(new Date('2026-08-04T00:01:00Z'));
      return digest;
    });

    jest.setSystemTime(new Date('2026-08-03T23:59:00Z'));
    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
    } as any);

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockMetricsService.increment).toHaveBeenCalledWith('digests_total', {
      outcome: 'skipped_stale_scheduled',
      type: DigestType.DAILY,
    });
  });

  it('re-reads subscription after assembly and skips an opt-out before send', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue(digest);
    mockUserQueryService.findById
      .mockResolvedValueOnce({ ...user, digestSubscribed: true })
      .mockResolvedValueOnce({ ...user, digestSubscribed: false });

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
    } as any);

    expect(mockDigestBootstrapService.buildDailyDigest).toHaveBeenCalled();
    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
  });

  it('does not mail or mark sent when digest assembly persisted FAILED', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue({
      id: 'digest-failed',
      status: 'failed',
      periodKey: 'daily:2026-12-15',
      htmlBody: 'not publishable',
    });

    await expect(
      processor.process({
        name: 'send-personal-digest',
        data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
      } as any),
    ).rejects.toThrow('Digest build failed for daily:daily:2026-12-15');

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockDigestQueryService.markSent).not.toHaveBeenCalled();
  });

  it('does not mail a failed snapshot when its build debug records an error', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue({
      id: 'digest-failed-debug',
      status: 'failed',
      periodKey: 'daily:2026-12-15',
      htmlBody: '<p>stale</p>',
      textBody: 'stale',
      buildDebug: { error: 'provider failure' },
    });

    await expect(
      processor.process({
        name: 'send-personal-digest',
        data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
      } as any),
    ).rejects.toThrow('Digest build failed for daily:daily:2026-12-15');

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockDigestQueryService.markSent).not.toHaveBeenCalled();
  });

  it('sends nothing and marks nothing for a persisted skipped-empty digest', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue({
      id: 'digest-empty',
      status: 'skipped_empty',
    });

    await processor.process({
      name: 'send-personal-digest',
      data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
    } as any);

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockDigestQueryService.markSent).not.toHaveBeenCalled();
  });

  it('marks the digest failed when sending throws', async () => {
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue(digest);
    mockMailService.sendDigest.mockRejectedValue(new Error('send failed'));

    await expect(
      processor.process({
        name: 'send-personal-digest',
        data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
      } as any),
    ).rejects.toThrow('send failed');

    expect(mockDigestQueryService.markFailed).toHaveBeenCalledWith('digest-1');
  });

  it('finalizes a scheduled resend without sending when the persisted user is unsubscribed', async () => {
    mockDigestQueryService.findByIdWithItems.mockResolvedValue({
      ...digest,
      status: 'draft',
      deliveryMode: 'scheduled',
      userId: 'user-1',
      user: { ...user, digestSubscribed: false },
    });

    await processor.process({ name: 'resend-digest', data: { digestId: 'digest-1' } } as any);

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
  });

  it('skips a delayed scheduled weekend resend before mailing', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-02T09:00:00Z'));
    mockDigestQueryService.findByIdWithItems.mockResolvedValue({
      ...digest,
      type: DigestType.DAILY,
      status: 'draft',
      deliveryMode: 'scheduled',
      userId: 'user-1',
      user: { ...user, timezone: 'UTC', digestSubscribed: true },
    });

    await processor.process({ name: 'resend-digest', data: { digestId: 'digest-1' } } as any);

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockDigestQueryService.markSent).not.toHaveBeenCalled();
  });

  it('finalizes a stale scheduled resend instead of retrying it on a later weekday', async () => {
    mockDigestQueryService.findByIdWithItems.mockResolvedValue({
      ...digest,
      type: DigestType.DAILY,
      periodKey: 'daily:2026-08-02',
      status: 'draft',
      deliveryMode: 'scheduled',
      userId: 'user-1',
      user: { ...user, digestSubscribed: true },
    });

    await processor.process({ name: 'resend-digest', data: { digestId: 'digest-1' } } as any);

    expect(mockMailService.sendDigest).not.toHaveBeenCalled();
    expect(mockMetricsService.increment).toHaveBeenCalledWith('digests_total', {
      outcome: 'skipped_stale_scheduled',
      type: DigestType.DAILY,
    });
  });

  it('does not apply the weekend guard to an administrator preview resend', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-02T09:00:00Z'));
    mockDigestQueryService.findByIdWithItems.mockResolvedValue({
      ...digest,
      type: DigestType.DAILY,
      status: 'draft',
      deliveryMode: 'admin_preview',
      userId: 'user-1',
      actualRecipientEmail: 'admin@example.com',
      user: { ...user, timezone: 'UTC', digestSubscribed: false },
    });

    await processor.process({ name: 'resend-digest', data: { digestId: 'digest-1' } } as any);

    expect(mockMailService.sendDigest).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'digest-1', deliveryMode: 'admin_preview' }),
      'admin@example.com',
    );
  });

  it('retries a legitimate mail failure with the already assembled digest content', async () => {
    const assembled = {
      id: 'digest-1',
      status: 'draft',
      htmlBody: '<p>assembled</p>',
      user: { email: user.email },
    };
    mockDigestBootstrapService.buildDailyDigest.mockResolvedValue(assembled);
    mockMailService.sendDigest
      .mockRejectedValueOnce(new Error('temporary mail failure'))
      .mockResolvedValueOnce(undefined);
    mockDigestQueryService.findByIdWithItems.mockResolvedValue(assembled);

    await expect(
      processor.process({
        name: 'send-personal-digest',
        data: { userId: 'user-1', type: DigestType.DAILY, periodKey: 'daily:2026-08-03' },
      } as any),
    ).rejects.toThrow('temporary mail failure');
    expect(mockDigestQueryService.markFailed).toHaveBeenCalledWith('digest-1');

    await processor.process({ name: 'resend-digest', data: { digestId: 'digest-1' } } as any);
    expect(mockMailService.sendDigest).toHaveBeenNthCalledWith(1, assembled, user.email);
    expect(mockMailService.sendDigest).toHaveBeenNthCalledWith(2, assembled, user.email);
    expect(mockDigestQueryService.markSent).toHaveBeenCalledWith('digest-1', user.email);
    expect(mockDigestBootstrapService.buildDailyDigest).toHaveBeenCalledTimes(1);
  });

  it('warns and does nothing for an unknown job name', async () => {
    await processor.process({ name: 'unknown-job', data: {} } as any);

    expect(mockDigestSweepService.runSweep).not.toHaveBeenCalled();
    expect(mockDigestBootstrapService.buildDailyDigest).not.toHaveBeenCalled();
  });
});
