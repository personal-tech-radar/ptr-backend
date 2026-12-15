import { TaxonomySourceProposalService } from './taxonomy-source-proposal.service';
import { SourceRole, SourceType } from '../entities/source.entity';
import { readFileSync } from 'fs';
import * as path from 'path';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return { ...actual, readFileSync: jest.fn(actual.readFileSync) };
});

describe('TaxonomySourceProposalService', () => {
  it('fails construction when a required taxonomy instruction is empty', () => {
    const readFileSync = (jest.requireMock('fs') as { readFileSync: jest.Mock }).readFileSync;
    readFileSync.mockReturnValue('');

    expect(() => new TaxonomySourceProposalService()).toThrow(
      'Required AI prompt is missing or empty: propose-taxonomy-sources.md',
    );
    readFileSync.mockImplementation(jest.requireActual('fs').readFileSync);
  });

  it('fails construction when a required taxonomy instruction is missing', () => {
    const readFileSync = (jest.requireMock('fs') as { readFileSync: jest.Mock }).readFileSync;
    readFileSync.mockImplementation(() => {
      throw new Error('ENOENT');
    });

    expect(() => new TaxonomySourceProposalService()).toThrow('ENOENT');
    readFileSync.mockImplementation(jest.requireActual('fs').readFileSync);
  });

  function instruction(name: string): string {
    return readFileSync(path.join(__dirname, '..', 'instructions', name), 'utf8');
  }

  function renderRequest(name: string, kind: string, taxonomyName: string, rejected = ''): string {
    return instruction(name)
      .replace('{{KIND}}', kind)
      .replace('{{NAME}}', taxonomyName)
      .replace('{{REJECTED_PROPOSALS}}', rejected);
  }

  function initializedService(create: jest.Mock): TaxonomySourceProposalService {
    const service = new TaxonomySourceProposalService();
    const previousKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'test-key-for-prompt-wiring';
    try {
      service.onModuleInit();
    } finally {
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previousKey;
    }
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    return service;
  }

  it('renders the complete technology instruction as the standalone initial request', async () => {
    const create = jest.fn().mockResolvedValue({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }],
    });
    const service = initializedService(create);

    await service.propose('Kubernetes', 'technology');

    const request = create.mock.calls[0][0];
    expect(request.messages).toEqual([
      {
        role: 'system',
        content: instruction('propose-technology-sources.md').replace('{{NAME}}', 'Kubernetes'),
      },
    ]);
    expect(request.messages[0].content).not.toContain('propose-sources-initial-request');
  });

  it('renders the complete interest instruction as the standalone initial request', async () => {
    const create = jest.fn().mockResolvedValue({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }],
    });
    const service = initializedService(create);

    await service.propose('Platform Engineering', 'interest');

    expect(create.mock.calls[0][0].messages).toEqual([
      {
        role: 'system',
        content: instruction('propose-taxonomy-sources.md').replace(
          '{{NAME}}',
          'Platform Engineering',
        ),
      },
    ]);
  });

  it('loads the retry request and passes rejected URLs and reasons only in that round', async () => {
    const create = jest.fn().mockResolvedValue({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }],
    });
    const service = initializedService(create);

    await service.propose('Kubernetes', 'technology', [
      { url: 'https://example.com/blog', reason: 'homepage is not a publication' },
    ]);

    const request = create.mock.calls[0][0];
    const rejected = '- https://example.com/blog: homepage is not a publication';
    expect(request.messages[0]).toEqual({
      role: 'system',
      content: instruction('propose-technology-sources.md').replace('{{NAME}}', 'Kubernetes'),
    });
    expect(request.messages[1]).toEqual({
      role: 'user',
      content: renderRequest(
        'propose-sources-retry-request.md',
        'technology',
        'Kubernetes',
        rejected,
      ),
    });
    expect(request.messages[1].content).toContain('https://example.com/blog');
    expect(request.messages[1].content).toContain('homepage is not a publication');
  });

  it('keeps the interest system prompt schema and fixed editorial role contract', () => {
    const prompt = instruction('propose-taxonomy-sources.md');

    expect(prompt).toContain('| `name` |');
    expect(prompt).toContain('| `url` |');
    expect(prompt).toContain('| `expectedSourceType` |');
    expect(prompt).toContain('| `reason` |');
    expect(prompt).toContain('| `breadth` |');
    expect(prompt).toContain('| `role` | `editorial`. |');
  });

  it('keeps the technology system prompt schema and all three source roles', () => {
    const prompt = instruction('propose-technology-sources.md');

    expect(prompt).toContain('| `name` |');
    expect(prompt).toContain('| `url` |');
    expect(prompt).toContain('| `expectedSourceType` |');
    expect(prompt).toContain('| `reason` |');
    expect(prompt).toContain('| `breadth` |');
    expect(prompt).toContain('| `role` |');
    expect(prompt).toContain('Role: `operational`.');
    expect(prompt).toContain('Role: `specialist`.');
    expect(prompt).toContain('Role: `editorial`.');
  });

  it('preserves the specialist role for dual-use vulnerability publications', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'CISA Advisories',
                  url: 'https://www.cisa.gov/news-events/cybersecurity-advisories',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Recurring vulnerability publications',
                  breadth: 'specialist',
                  role: SourceRole.SPECIALIST,
                },
              ],
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('OpenSSL', 'technology')).resolves.toEqual([
      expect.objectContaining({ role: SourceRole.SPECIALIST }),
    ]);
  });

  it('passes rejected URLs and reasons to a bounded follow-up round', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        { finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await service.propose('OpenTelemetry', 'technology', [
      { url: 'https://example.com/blog', reason: 'homepage is not a publication' },
    ]);

    expect(create.mock.calls[0][0].messages[1].content).toContain(
      'https://example.com/blog: homepage is not a publication',
    );
  });

  it('uses the retry instruction for an explicit empty-rejection follow-up', async () => {
    const service = initializedService(jest.fn().mockResolvedValue({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ candidates: [] }) } }],
    }));
    const create = (service as any).openai.chat.completions.create as jest.Mock;

    await service.propose('OpenTelemetry', 'technology', [], { followUp: true });

    expect(create.mock.calls[0][0].messages[1].content).toBe(
      renderRequest('propose-sources-retry-request.md', 'technology', 'OpenTelemetry'),
    );
  });

  it('forces operational URLs to the operational role and rejects non-editorial interest roles', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'Release feed',
                  url: 'https://github.com/nestjs/nest/releases.atom',
                  expectedSourceType: SourceType.ATOM,
                  reason: 'Official releases',
                  breadth: 'specialist',
                  role: SourceRole.SPECIALIST,
                },
                {
                  name: 'Security specialist',
                  url: 'https://security.example.com/blog',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Security coverage',
                  breadth: 'specialist',
                  role: SourceRole.SPECIALIST,
                },
              ],
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('Security', 'interest')).resolves.toEqual([]);
    await expect(service.propose('NestJS', 'technology')).resolves.toEqual([
      expect.objectContaining({ role: SourceRole.OPERATIONAL }),
      expect.objectContaining({ role: SourceRole.SPECIALIST }),
    ]);
  });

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
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'OpenTelemetry Blog',
                  url: 'https://opentelemetry.io/blog/',
                  expectedSourceType: SourceType.WEB,
                  streamKey: 'legacy-stream',
                  reason: 'Official project publication',
                  breadth: 'specialist',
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
        breadth: 'specialist',
      },
    ]);
  });

  it('keeps valid feed and publication-section proposals while filtering legal destinations', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'Feed',
                  url: 'https://example.com/feed.xml',
                  expectedSourceType: SourceType.RSS,
                  reason: 'Feed',
                  breadth: 'broad',
                },
                {
                  name: 'Blog',
                  url: 'https://example.com/blog/',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Blog',
                  breadth: 'specialist',
                },
                {
                  name: 'Privacy',
                  url: 'https://example.com/privacy-policy',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Privacy',
                  breadth: 'specialist',
                },
                {
                  name: 'Missing breadth',
                  url: 'https://example.com/known-blog/',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Missing contract field',
                },
              ],
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('OpenTelemetry', 'technology')).resolves.toEqual([
      expect.objectContaining({
        name: 'Feed',
        expectedSourceType: SourceType.RSS,
        breadth: 'broad',
      }),
      expect.objectContaining({
        name: 'Blog',
        expectedSourceType: SourceType.WEB,
        breadth: 'specialist',
      }),
    ]);
  });

  it('caps a large provider response at five validated candidates', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: Array.from({ length: 7 }, (_, i) => ({
                name: `Source ${i}`,
                url: `https://example.com/blog/${i}`,
                expectedSourceType: SourceType.WEB,
                reason: 'Recurring technical publication',
                breadth: 'specialist',
              })),
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('Security', 'interest')).resolves.toHaveLength(5);
  });

  it('does not falsely reject editorial policy-engineering sections', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              candidates: [
                {
                  name: 'Policy Engineering',
                  url: 'https://example.com/blog/policy-engineering/',
                  expectedSourceType: SourceType.WEB,
                  reason: 'Technical policy engineering publication',
                  breadth: 'specialist',
                },
              ],
            }),
          },
        },
      ],
    });
    Object.defineProperty(service, 'openai', { value: { chat: { completions: { create } } } });
    Object.defineProperty(service, 'prompt', { value: 'prompt' });

    await expect(service.propose('Policy', 'technology')).resolves.toHaveLength(1);
  });
});
