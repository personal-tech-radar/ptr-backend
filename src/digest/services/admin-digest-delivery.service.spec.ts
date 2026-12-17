import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminDigestDeliveryService } from './admin-digest-delivery.service';
import { DigestStatus, DigestType } from '../entities/digest.entity';

describe('AdminDigestDeliveryService', () => {
  const user = {
    id: 'user-1',
    email: 'target@example.com',
    emailVerifiedAt: new Date(),
    onboardingCompletedAt: new Date(),
  };
  const digest = { id: 'digest-1', status: DigestStatus.DRAFT, type: DigestType.DAILY };
  let service: AdminDigestDeliveryService;
  let users: { findById: jest.Mock };
  let bootstrap: { buildDailyDigest: jest.Mock };
  let personalBuilder: { buildForUser: jest.Mock };
  let query: { markSent: jest.Mock; markFailed: jest.Mock };
  let mail: { sendDigest: jest.Mock };
  let digests: { findOne: jest.Mock };
  let facts: { findOne: jest.Mock };
  let dataSource: { createQueryRunner: jest.Mock };

  beforeEach(() => {
    users = { findById: jest.fn().mockResolvedValue(user) };
    bootstrap = { buildDailyDigest: jest.fn().mockResolvedValue(digest) };
    personalBuilder = { buildForUser: jest.fn().mockResolvedValue(digest) };
    query = { markSent: jest.fn(), markFailed: jest.fn() };
    mail = { sendDigest: jest.fn() };
    digests = { findOne: jest.fn().mockResolvedValue(null) };
    facts = { findOne: jest.fn().mockResolvedValue(null) };
    dataSource = {
      createQueryRunner: jest.fn(() => ({
        connect: jest.fn(),
        query: jest.fn(),
        release: jest.fn(),
      })),
    };
    service = new AdminDigestDeliveryService(
      users as never,
      bootstrap as never,
      personalBuilder as never,
      query as never,
      mail as never,
      digests as never,
      facts as never,
      dataSource as never,
    );
    delete process.env.PTR_ARTICLE_REPAIR_MODE;
  });

  it('rebuilds a non-scheduled revision without changing the original delivery fact', async () => {
    const original = {
      id: 'original-digest',
      status: DigestStatus.SENT,
      periodStart: new Date('2026-12-10T00:00:00.000Z'),
      periodEnd: new Date('2026-12-10T23:59:59.000Z'),
      items: [{ position: 1, articleId: 'old-article', direction: 'discover' }],
    };
    const revision = {
      id: 'revision-digest',
      status: DigestStatus.DRAFT,
      deliveryMode: 'admin_preview',
    };
    const persistedRevision = {
      ...revision,
      items: [{ position: 1, articleId: 'new-article', direction: 'protect' }],
    };
    digests.findOne
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(persistedRevision)
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(persistedRevision);
    facts.findOne.mockResolvedValue({ id: 'original-fact' });
    personalBuilder.buildForUser.mockResolvedValue(revision);

    await expect(
      service.sendDailyRevision('user-1', 'daily:2026-12-10', true),
    ).resolves.toMatchObject({
      sent: false,
      previewOnly: true,
      items: [{ articleId: 'new-article', position: 1, direction: 'protect' }],
    });
    await expect(service.sendDailyRevision('user-1', 'daily:2026-12-10')).resolves.toEqual({
      accepted: true,
      sent: true,
      digestId: 'revision-digest',
      originalDigestId: 'original-digest',
      revisionPeriodKey: 'revision:daily:2026-12-10',
      selectionUnchanged: false,
      items: [{ articleId: 'new-article', position: 1, direction: 'protect' }],
    });
    expect(personalBuilder.buildForUser).toHaveBeenCalledWith(
      user,
      DigestType.DAILY,
      'revision:daily:2026-12-10',
      expect.anything(),
    );
    expect(mail.sendDigest).toHaveBeenCalledWith(
      persistedRevision,
      user.email,
      'ptr-daily-revision-user-1-2026-12-10',
    );
    expect(query.markSent).toHaveBeenCalledWith('revision-digest', user.email);
  });

  it('sends an unchanged nonempty revision and reports the comparison', async () => {
    const original = {
      id: 'original-digest',
      status: DigestStatus.SENT,
      items: [{ position: 1, articleId: 'same', direction: 'discover' }],
    };
    const revision = {
      id: 'revision-digest',
      status: DigestStatus.DRAFT,
    };
    const persistedRevision = {
      ...revision,
      items: [{ position: 1, articleId: 'same', direction: 'discover' }],
    };
    digests.findOne
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(persistedRevision);
    facts.findOne.mockResolvedValue({ id: 'original-fact' });
    personalBuilder.buildForUser.mockResolvedValue(revision);

    await expect(
      service.sendDailyRevision('user-1', 'daily:2026-12-10', true),
    ).resolves.toMatchObject({
      sent: false,
      previewOnly: true,
      selectionUnchanged: true,
      originalDigestId: 'original-digest',
    });
    expect(mail.sendDigest).not.toHaveBeenCalled();
  });

  it('sends once to the selected user email and marks scheduled delivery sent', async () => {
    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).resolves.toEqual({
      accepted: true,
      sent: true,
      digestId: 'digest-1',
    });

    expect(mail.sendDigest).toHaveBeenCalledWith(
      digest,
      user.email,
      'ptr-daily-user-1-daily:2026-12-10',
    );
    expect(query.markSent).toHaveBeenCalledWith('digest-1', user.email);
    expect(mail.sendDigest).toHaveBeenCalledTimes(1);
  });

  it('finalizes direct scheduled delivery without building when the user is unsubscribed', async () => {
    users.findById.mockResolvedValue({ ...user, digestSubscribed: false });

    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).resolves.toMatchObject({
      accepted: true,
      sent: false,
      skipped: 'unsubscribed',
    });
    expect(bootstrap.buildDailyDigest).not.toHaveBeenCalled();
    expect(mail.sendDigest).not.toHaveBeenCalled();
  });

  it('rejects an existing digest or delivery fact before rebuilding or sending', async () => {
    digests.findOne.mockResolvedValue({ id: 'existing' });

    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).rejects.toThrow(
      ConflictException,
    );
    expect(bootstrap.buildDailyDigest).not.toHaveBeenCalled();
    expect(mail.sendDigest).not.toHaveBeenCalled();
  });

  it('returns a successful empty result without sending', async () => {
    bootstrap.buildDailyDigest.mockResolvedValue({
      id: 'empty',
      status: DigestStatus.SKIPPED_EMPTY,
    });

    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).resolves.toEqual({
      accepted: true,
      sent: false,
      digestId: 'empty',
      skipped: 'empty',
    });
    expect(mail.sendDigest).not.toHaveBeenCalled();
    expect(query.markSent).not.toHaveBeenCalled();
  });

  it('marks the digest failed when delivery fails before markSent', async () => {
    const error = new Error('Resend unavailable');
    mail.sendDigest.mockRejectedValue(error);

    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).rejects.toBe(error);
    expect(query.markSent).not.toHaveBeenCalled();
    expect(query.markFailed).toHaveBeenCalledWith('digest-1');
  });

  it('operates while article repair mode is enabled without using the queue processor', async () => {
    process.env.PTR_ARTICLE_REPAIR_MODE = '1';

    await service.sendDaily('user-1', 'daily:2026-12-10');

    expect(mail.sendDigest).toHaveBeenCalledWith(
      digest,
      user.email,
      'ptr-daily-user-1-daily:2026-12-10',
    );
  });

  it('rejects users who are not eligible for scheduled delivery', async () => {
    users.findById.mockResolvedValue({ ...user, onboardingCompletedAt: null });

    await expect(service.sendDaily('user-1', 'daily:2026-12-10')).rejects.toThrow(
      BadRequestException,
    );
    expect(bootstrap.buildDailyDigest).not.toHaveBeenCalled();
  });

  it.each(['daily:2026-99-99', 'daily:2026-02-29', 'daily:2026-04-31'])(
    'rejects non-real period key %s',
    (periodKey) => {
      return expect(service.sendDaily('user-1', periodKey))
        .rejects.toThrow(BadRequestException)
        .then(() => expect(users.findById).not.toHaveBeenCalled());
    },
  );

  it('serializes concurrent requests so only one sends', async () => {
    let lockTail = Promise.resolve();
    const queryRunners: Array<{ query: jest.Mock; release: jest.Mock }> = [];
    dataSource.createQueryRunner.mockImplementation(() => {
      let releaseLock = () => undefined;
      const runner = {
        connect: jest.fn(),
        query: jest.fn(async (sql: string) => {
          if (sql.includes('pg_advisory_lock')) {
            const previous = lockTail;
            let resolveLock!: () => void;
            lockTail = new Promise<void>((resolve) => {
              resolveLock = resolve;
            });
            await previous;
            releaseLock = resolveLock;
          } else {
            releaseLock();
          }
        }),
        release: jest.fn(),
      };
      queryRunners.push(runner);
      return runner;
    });
    let digestLookupCount = 0;
    digests.findOne.mockImplementation(() => {
      digestLookupCount += 1;
      return digestLookupCount === 1 ? null : digest;
    });

    const results = await Promise.allSettled([
      service.sendDaily('user-1', 'daily:2026-12-10'),
      service.sendDaily('user-1', 'daily:2026-12-10'),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(mail.sendDigest).toHaveBeenCalledTimes(1);
    expect(queryRunners).toHaveLength(2);
  });
});
