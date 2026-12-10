import { TaxonomySourceProposalService } from './taxonomy-source-proposal.service';
import { SourceType } from '../entities/source.entity';
import { readFileSync } from 'fs';
import * as path from 'path';

describe('TaxonomySourceProposalService', () => {
  it('keeps the source prompt focused on known publications and broad or specialist coverage', () => {
    const prompt = readFileSync(
      path.join(__dirname, '..', 'instructions', 'propose-taxonomy-sources.txt'),
      'utf8',
    );

    expect(prompt).toContain('never invent a path');
    expect(prompt).toContain('Google or Microsoft engineering blogs');
    expect(prompt).toContain('at most five objects');
    expect(prompt).toContain('breadth must be "broad" or "specialist"');
    expect(prompt).toContain('not a requirement that every article');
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
      expect.objectContaining({ name: 'Feed', expectedSourceType: SourceType.RSS, breadth: 'broad' }),
      expect.objectContaining({ name: 'Blog', expectedSourceType: SourceType.WEB, breadth: 'specialist' }),
    ]);
  });

  it('caps a large provider response at five validated candidates', async () => {
    const service = new TaxonomySourceProposalService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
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
