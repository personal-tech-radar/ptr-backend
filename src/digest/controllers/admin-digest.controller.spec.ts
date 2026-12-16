import { AdminDigestController } from './admin-digest.controller';
import { DigestType } from '../entities/digest.entity';
import type { CurrentAdministrator } from '../../administrators/interfaces/current-administrator.interface';

describe('AdminDigestController trigger', () => {
  const administrator: CurrentAdministrator = {
    id: 'admin-1',
    email: 'actual-admin@example.com',
    tokenVersion: 1,
    jti: 'jti-1',
    expiresAt: new Date('2026-12-31T00:00:00Z'),
  };
  const digestBootstrapService = { buildAdministratorPreview: jest.fn() };
  const adminDigestReplayService = { triggerDated: jest.fn() };
  const queueService = { addResendDigestJob: jest.fn() };
  const controller = new AdminDigestController(
    {} as never,
    queueService as never,
    digestBootstrapService as never,
    {} as never,
    adminDigestReplayService as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    digestBootstrapService.buildAdministratorPreview.mockResolvedValue({ id: 'legacy-digest' });
    adminDigestReplayService.triggerDated.mockResolvedValue({
      accepted: true,
      digestId: 'dated-digest',
      status: 'draft',
      queued: true,
      reused: false,
    });
  });

  it('preserves the legacy undated trigger and queues its stored snapshot', async () => {
    await expect(
      controller.trigger({ userId: 'user-1', type: DigestType.DAILY }, administrator),
    ).resolves.toEqual({ accepted: true, digestId: 'legacy-digest' });

    expect(digestBootstrapService.buildAdministratorPreview).toHaveBeenCalledWith(
      'user-1',
      DigestType.DAILY,
      administrator.id,
      administrator.email,
    );
    expect(queueService.addResendDigestJob).toHaveBeenCalledWith('legacy-digest');
    expect(adminDigestReplayService.triggerDated).not.toHaveBeenCalled();
  });

  it.each([DigestType.DAILY, DigestType.WEEKLY])(
    'routes a dated %s trigger through the isolated replay service',
    async (type) => {
      const dto = {
        userId: 'target-user',
        type,
        date: '2026-12-11',
        email: 'forged@example.com',
      };

      await expect(controller.trigger(dto, administrator)).resolves.toMatchObject({
        accepted: true,
        digestId: 'dated-digest',
      });

      expect(adminDigestReplayService.triggerDated).toHaveBeenCalledWith(
        'target-user',
        type,
        '2026-12-11',
        administrator.id,
        administrator.email,
      );
      expect(digestBootstrapService.buildAdministratorPreview).not.toHaveBeenCalled();
      expect(queueService.addResendDigestJob).not.toHaveBeenCalled();
    },
  );

  it('passes through a failed dated result with accepted false and does not add another queue job', async () => {
    adminDigestReplayService.triggerDated.mockResolvedValue({
      accepted: false,
      digestId: 'failed-digest',
      status: 'failed',
      queued: false,
      reused: true,
    });

    await expect(
      controller.trigger(
        { userId: 'target-user', type: DigestType.DAILY, date: '2026-12-11' },
        administrator,
      ),
    ).resolves.toEqual({
      accepted: false,
      digestId: 'failed-digest',
      status: 'failed',
      queued: false,
      reused: true,
    });
    expect(queueService.addResendDigestJob).not.toHaveBeenCalled();
  });
});
