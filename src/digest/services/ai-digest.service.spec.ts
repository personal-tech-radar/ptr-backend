/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { DigestDirection } from '../entities/digest-item.entity';
import { AiDigestService } from './ai-digest.service';

describe('AiDigestService direction classification', () => {
  const analysis = {
    longSummary: 'A stored global article summary.',
    shortSummary: 'Short summary',
    article: {
      title: 'Load testing report',
      rawContent: 'Load testing exposed timeout failures under sustained traffic.',
      summaryFromFeed: 'Feed summary',
    },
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
    const service = serviceWithResponses(
      'not json',
      '{"direction":"protect","protectEvidence":[{"type":"testing","excerpt":"Load testing exposed timeout failures"}]}',
    );

    await expect(service.classifyDirection(analysis, ['security'], ['Postgres'])).resolves.toEqual({
      discoverFit: false,
      protectFit: true,
      protectEvidence: [{ type: 'testing', excerpt: 'Load testing exposed timeout failures' }],
      preferredDirection: DigestDirection.PROTECT,
    });
    expect((service as any).openai.chat.completions.create).toHaveBeenCalledTimes(2);
    expect(
      (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0].content,
    ).toContain('A stored global article summary.');
    expect(
      (service as any).openai.chat.completions.create.mock.calls[1][0].messages[0].content,
    ).toContain('Load testing exposed timeout failures');
  });

  it('accepts an explicit neither-fit result instead of retrying or throwing', async () => {
    const service = serviceWithResponses(
      'not json',
      '{"discoverFit":false,"protectFit":false,"preferredDirection":null}',
    );

    await expect(service.classifyDirection(analysis, [], [])).resolves.toEqual({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
    expect((service as any).openai.chat.completions.create).toHaveBeenCalledTimes(2);
  });

  it('rejects Protect when the model supplies no article-grounded evidence', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":true,"protectFit":true,"protectEvidence":[{"type":"reliability","excerpt":"reliability production"}],"preferredDirection":"protect"}',
    );
    await expect(service.classifyDirection(analysis, [], [])).resolves.toEqual({
      discoverFit: true,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: DigestDirection.DISCOVER,
    });
  });

  it('accepts a valid neither-fit result so the caller can skip the article', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":false,"protectEvidence":[],"preferredDirection":null}',
    );
    await expect(service.classifyDirection(analysis, [], [])).resolves.toEqual({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
  });

  it('chooses a deterministic direction when a qualifying fit omits preferredDirection', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":true,"protectFit":false,"protectEvidence":[],"preferredDirection":null}',
    );
    await expect(service.classifyDirection(analysis, [], [])).resolves.toEqual({
      discoverFit: true,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: DigestDirection.DISCOVER,
    });
  });

  it('retries a length-truncated response without logging model content', async () => {
    const service = new AiDigestService();
    const create = jest
      .fn()
      .mockResolvedValueOnce({
        choices: [{ finish_reason: 'length', message: { content: '{"discoverFit":true' } }],
      })
      .mockResolvedValueOnce({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content:
                '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"testing","excerpt":"Load testing exposed timeout failures"}],"preferredDirection":"protect"}',
            },
          },
        ],
      });
    (service as any).openai = { chat: { completions: { create } } };

    await expect(service.classifyDirection(analysis, [], [])).resolves.toEqual({
      discoverFit: false,
      protectFit: true,
      protectEvidence: [{ type: 'testing', excerpt: 'Load testing exposed timeout failures' }],
      preferredDirection: DigestDirection.PROTECT,
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0].max_tokens).toBe(350);
    expect(create.mock.calls[1][0].max_tokens).toBe(350);
  });

  it('grounds testing evidence across HTML tags/entities and prefers Protect for both-fit testing', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":true,"protectFit":true,"protectEvidence":[{"type":"testing","excerpt":"Load testing exposed timeout failures"}],"preferredDirection":"discover"}',
    );
    const htmlAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        rawContent:
          '<article><p>AI coding agents changed the workflow.</p><p>Load&nbsp;testing exposed <strong>timeout failures</strong> under sustained traffic.</p></article>',
      },
    };

    await expect(service.classifyDirection(htmlAnalysis, [], [])).resolves.toEqual({
      discoverFit: true,
      protectFit: true,
      protectEvidence: [{ type: 'testing', excerpt: 'Load testing exposed timeout failures' }],
      preferredDirection: DigestDirection.PROTECT,
    });
  });

  it('passes source role, exact technology, and stored Protect evidence to the classifier', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"CVE-2026-1234 requires patching"}],"preferredDirection":"protect"}',
    );
    const contextualAnalysis = {
      ...analysis,
      affectedTechnology: 'Express.js',
      protectContent: {
        summary: 'CVE-2026-1234 requires patching.',
        evidence: ['CVE-2026-1234 requires patching'],
        actions: ['Patch Express.js'],
      },
      article: {
        ...analysis.article,
        source: {
          role: 'operational',
          eligibleDirections: ['protect'],
          preferredDirection: 'protect',
        },
        rawContent: 'CVE-2026-1234 requires patching before the next deployment.',
      },
    };

    await expect(
      service.classifyDirection(contextualAnalysis, [], ['Express.js']),
    ).resolves.toEqual(expect.objectContaining({ protectFit: true }));
    const prompt = (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0]
      .content;
    expect(prompt).toContain('Source role: operational');
    expect(prompt).toContain(
      'Affected technology (use only as supporting context, not as evidence): Express.js',
    );
    expect(prompt).toContain('CVE-2026-1234 requires patching');
  });
});
