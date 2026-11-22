/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { DigestDirection } from '../entities/digest-item.entity';
import { AiDigestService } from './ai-digest.service';

describe('AiDigestService direction classification', () => {
  const analysis = {
    longSummary: 'A stored global article summary.',
    shortSummary: 'Short summary',
    article: { summaryFromFeed: 'Feed summary' },
  } as any;

  function serviceWithResponses(...contents: string[]): AiDigestService {
    const service = new AiDigestService();
    (service as any).openai = {
      chat: {
        completions: {
          create: jest.fn(() =>
            Promise.resolve({ choices: [{ message: { content: contents.shift() } }] }),
          ),
        },
      },
    };
    return service;
  }

  it('retries invalid output and accepts a valid direction', async () => {
    const service = serviceWithResponses('{"direction":"unknown"}', '{"direction":"protect"}');

    await expect(service.classifyDirection(analysis, ['security'], ['Postgres'])).resolves.toBe(
      DigestDirection.PROTECT,
    );
    expect((service as any).openai.chat.completions.create).toHaveBeenCalledTimes(2);
    expect(
      (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0].content,
    ).toContain('A stored global article summary.');
  });

  it('fails after two invalid responses rather than assigning a fallback section', async () => {
    const service = serviceWithResponses('not json', '{"direction":"other"}');

    await expect(service.classifyDirection(analysis, [], [])).rejects.toThrow(
      'Unable to classify digest direction after retry',
    );
    expect((service as any).openai.chat.completions.create).toHaveBeenCalledTimes(2);
  });
});
