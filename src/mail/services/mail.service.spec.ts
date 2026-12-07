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

  it('uses the configured verified sender for digest delivery', async () => {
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
      from: 'digest@personalradar.dev',
      to: 'user@example.com',
      subject: digest.subject,
      html: digest.htmlBody,
      text: digest.textBody,
    });
  });
});
