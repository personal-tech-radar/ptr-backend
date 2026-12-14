import { TaxonomySourceProposalService } from './taxonomy-source-proposal.service';
import { SourceRole, SourceType } from '../entities/source.entity';
import { readFileSync } from 'fs';
import * as path from 'path';

describe('TaxonomySourceProposalService', () => {
  it('keeps the source prompt focused on known publications and broad or specialist coverage', () => {
    const prompt = readFileSync(
      path.join(__dirname, '..', 'instructions', 'propose-taxonomy-sources.md'),
      'utf8',
    );

    expect(prompt).toContain('never invent a path');
    expect(prompt).toContain('broad technical blogs');
    expect(prompt).toContain('at most five objects');
    expect(prompt).toContain('breadth must be "broad" or');
    expect(prompt).toContain('"specialist", role must be "editorial" only');
    expect(prompt).toContain('not a requirement that every article');
    expect(prompt).toContain('role must be "editorial" only');
    expect(prompt).toContain('do not propose security-section URLs');
    expect(prompt).toContain('vulnerability or');
    expect(prompt).toContain('advisory publications');
    expect(prompt).toContain('release feeds');
    expect(prompt).not.toContain('specialist security or IT technology journalism');
  });

  it('keeps technology discovery roles split between operational advisories and specialist journalism', () => {
    const prompt = readFileSync(
      path.join(__dirname, '..', 'instructions', 'propose-technology-sources.md'),
      'utf8',
    );

    expect(prompt).toContain('independent vulnerability-specialist journalism and blogs');
    expect(prompt).toContain('role specialist');
    expect(prompt).toContain('dual-use');
    expect(prompt).toContain('Official security advisories');
    expect(prompt).toContain('role operational and are Protect-only');
    expect(prompt).toContain('GitHub Releases feeds');
    expect(prompt).toContain('must never be treated as Discover content');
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
