import { TaxonomySourceProposalService } from './taxonomy-source-proposal.service';
import { SourceType } from '../entities/source.entity';

describe('TaxonomySourceProposalService', () => {
  it('converts provider authentication errors into BullMQ-safe domain failures', async () => {
    const service = new TaxonomySourceProposalService();
    Object.defineProperty(service, 'openai', {
      value: {
        chat: {
          completions: {
            create: jest
              .fn()
              .mockRejectedValue(
                Object.assign(new Error('Incorrect API key sk-secret-fragment'), { status: 401 }),
              ),
          },
        },
      },
    });

    await expect(service.propose('OpenTelemetry', 'technology')).rejects.toThrow(
      'provider=openai status=401 requestType=taxonomy-source-proposal retryable=false',
    );
    await service.propose('OpenTelemetry', 'technology').catch((error: Error) => {
      expect(error.message).not.toContain('sk-secret-fragment');
      expect(error.stack).not.toContain('sk-secret-fragment');
    });
  });

  it('parses proposals without requiring or returning a stream key', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'OpenTelemetry Blog',
                  url: 'https://opentelemetry.io/blog/',
                  expectedSourceType: SourceType.WEB,
                  streamKey: 'legacy-stream',
                  reason: 'Official project publication',
                },
              ],
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', {
      value: { chat: { completions: { create } } },
    });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('OpenTelemetry', 'technology')).resolves.toEqual([
      {
        name: 'OpenTelemetry Blog',
        url: 'https://opentelemetry.io/blog/',
        expectedSourceType: SourceType.WEB,
        reason: 'Official project publication',
      },
    ]);
    expect(create.mock.calls[0][0].messages[1].content).toBe(
      'Kind: technology\nName: OpenTelemetry',
    );
  });
});
