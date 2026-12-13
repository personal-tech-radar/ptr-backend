import { Resend } from 'resend';
import { MailService } from './mail.service';

jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null }) },
  })),
}));

describe('MailService', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  it('requires the Resend API key at construction time', () => {
    delete process.env.RESEND_API_KEY;

    expect(() => new MailService()).toThrow('RESEND_API_KEY is required');
  });

  it('uses the configured verified sender with the product display name for digest delivery', async () => {
    process.env.RESEND_API_KEY = 're_test';
    process.env.DIGEST_FROM_EMAIL = 'digest@personalradar.dev';
    const service = new MailService();
    const digest = {
      id: 'digest-1',
      subject: 'Daily Digest / 2026.12.08',
      htmlBody: '<p>html</p>',
      textBody: 'text',
    } as any;

    await service.sendDigest(digest, 'user@example.com');

    expect(Resend).toHaveBeenCalledWith('re_test');
    const resend = (service as any).resend as { emails: { send: jest.Mock } };
    expect(resend.emails.send).toHaveBeenCalledWith({
      from: 'Personal Tech Radar <digest@personalradar.dev>',
      to: 'user@example.com',
      subject: digest.subject,
      html: digest.htmlBody,
      text: digest.textBody,
    });
  });

  it.each([
    [
      'verification',
      (service: MailService) =>
        service.sendVerificationEmail('user@example.com', 'User', 'verify-token'),
    ],
    [
      'password reset',
      (service: MailService) =>
        service.sendPasswordResetEmail('user@example.com', 'User', 'reset-token'),
    ],
  ])('uses the same display-name sender for %s email', async (_name, send) => {
    process.env.RESEND_API_KEY = 're_test';
    process.env.DIGEST_FROM_EMAIL = 'digest@personalradar.dev';
    process.env.FRONT_APP_URL = 'http://localhost:4300';
    const service = new MailService();

    await send(service);

    const resend = (service as any).resend as { emails: { send: jest.Mock } };
    expect(resend.emails.send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Personal Tech Radar <digest@personalradar.dev>',
      }),
    );
  });

  it('does not duplicate the display name when it is already configured', async () => {
    process.env.RESEND_API_KEY = 're_test';
    process.env.DIGEST_FROM_EMAIL = 'Personal Tech Radar <digest@personalradar.dev>';
    const service = new MailService();
    const digest = {
      id: 'digest-1',
      subject: 'Subject',
      htmlBody: '<p>html</p>',
      textBody: 'text',
    } as any;

    await service.sendDigest(digest, 'user@example.com');

    const resend = (service as any).resend as { emails: { send: jest.Mock } };
    expect(resend.emails.send.mock.calls[0][0].from).toBe(
      'Personal Tech Radar <digest@personalradar.dev>',
    );
  });

  it.each(['not-an-email', 'digest@example', 'digest@example.com\r\nBcc: attacker@example.com'])(
    'rejects an unsafe configured sender: %s',
    async (configuredSender) => {
      process.env.RESEND_API_KEY = 're_test';
      process.env.DIGEST_FROM_EMAIL = configuredSender;
      const service = new MailService();
      const digest = {
        id: 'digest-1',
        subject: 'Subject',
        htmlBody: '<p>html</p>',
        textBody: 'text',
      } as any;

      await expect(service.sendDigest(digest, 'user@example.com')).rejects.toThrow(
        'DIGEST_FROM_EMAIL must be a valid email address',
      );
    },
  );
});
