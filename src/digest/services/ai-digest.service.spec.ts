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
            Promise.resolve({
              choices: [{ finish_reason: 'stop', message: { content: contents.shift() } }],
            }),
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

  it('rejects a paraphrased security excerpt even when its words appear in the source', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"This Node.js 22.24.0 release addresses multiple security vulnerabilities."}],"preferredDirection":"protect"}',
    );
    const nodeAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        title: 'Node.js 22.24.0 security release',
        rawContent: 'CVE-2026-143941: http2: keep FileHandle alive during in-flight reads — High',
      },
    };

    await expect(service.classifyDirection(nodeAnalysis, [], ['Node.js'])).resolves.toEqual({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
  });

  it('accepts an exact CVE identifier as security evidence', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"CVE-2026-143941"}],"preferredDirection":"protect"}',
    );
    const nodeAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        rawContent: 'CVE-2026-143941: http2: keep FileHandle alive during in-flight reads — High',
      },
    };

    await expect(service.classifyDirection(nodeAnalysis, [], [])).resolves.toEqual(
      expect.objectContaining({
        protectFit: true,
        protectEvidence: [{ type: 'security', excerpt: 'CVE-2026-143941' }],
      }),
    );
  });

  it('accepts exact persisted Redis Sentinel security evidence with inject and code-execution wording', async () => {
    const excerpt =
      'crafted value could inject lines into the Sentinel configuration, leading to Remote Code Execution';
    const service = serviceWithResponses(
      `{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"${excerpt}"}],"preferredDirection":"protect"}`,
    );
    const redisAnalysis = {
      ...analysis,
      affectedTechnology: 'Redis',
      protectContent: {
        summary: 'Redis Sentinel security fix.',
        evidence: [excerpt],
        actions: ['Upgrade Redis Sentinel.'],
      },
      article: {
        ...analysis.article,
        title: 'Redis Sentinel security release',
        rawContent: `The fix addresses a vulnerability: ${excerpt}.`,
      },
    };

    await expect(service.classifyDirection(redisAnalysis, [], ['Redis'])).resolves.toEqual(
      expect.objectContaining({
        protectFit: true,
        protectEvidence: [{ type: 'security', excerpt }],
      }),
    );
    const prompt = (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0]
      .content;
    expect(prompt).toContain('reuse one exact non-empty evidence excerpt verbatim');
    expect(prompt).toContain(excerpt);
  });

  it('rejects a routine signed and verified release even when the model marks it Protect', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"signed and verified release"}],"preferredDirection":"protect"}',
    );
    const routineAnalysis = {
      ...analysis,
      protectContent: {
        summary: 'Routine release publication.',
        evidence: ['signed and verified release'],
        actions: [],
      },
      article: {
        ...analysis.article,
        title: 'Redis routine release',
        rawContent: 'This signed and verified release contains routine maintenance updates.',
      },
    };

    await expect(service.classifyDirection(routineAnalysis, [], ['Redis'])).resolves.toEqual({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
  });

  it('rejects generic security-release evidence from title or summary', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"security","excerpt":"security release"}],"preferredDirection":"protect"}',
    );
    const genericAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        title: 'Node.js security release',
        rawContent: 'The release is now available.',
        summaryFromFeed: 'This security release includes important fixes.',
      },
    };

    await expect(service.classifyDirection(genericAnalysis, [], [])).resolves.toEqual({
      discoverFit: false,
      protectFit: false,
      protectEvidence: [],
      preferredDirection: null,
    });
  });

  it.each([
    'fix(mongo): keep replica set containers running',
    'fix(traefik): reconnect isolated networks',
  ])('accepts exact concrete reliability evidence: %s', async (excerpt) => {
    const service = serviceWithResponses(
      `{"discoverFit":false,"protectFit":true,"protectEvidence":[{"type":"reliability","excerpt":"${excerpt}"}],"preferredDirection":"protect"}`,
    );
    const reliabilityAnalysis = {
      ...analysis,
      article: { ...analysis.article, rawContent: `Release notes: ${excerpt}.` },
    };

    await expect(service.classifyDirection(reliabilityAnalysis, [], [])).resolves.toEqual(
      expect.objectContaining({
        protectFit: true,
        protectEvidence: [{ type: 'reliability', excerpt }],
      }),
    );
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
    expect(create.mock.calls[0][0].max_completion_tokens).toBe(8192);
    expect(create.mock.calls[1][0].max_completion_tokens).toBe(8192);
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

  it('states that generated actionability cannot turn policy or process debate into Discover', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":false,"protectFit":false,"protectEvidence":[],"preferredDirection":null}',
    );
    const policyAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        title: 'Anthropic policy and AI risk update',
        rawContent:
          'The organization discusses policy options and calls for responsible AI governance.',
      },
      longSummary: 'Teams can apply this guidance to improve their AI risk posture.',
      practicalValue: 'Adopt the recommended governance approach.',
    };

    await service.classifyDirection(policyAnalysis, ['AI safety'], []);
    const prompt = (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0]
      .content;
    expect(prompt).toContain(
      'concrete technical mechanism, design, implementation, incident lesson, or reproducible practice',
    );
    expect(prompt).toContain('SOURCE ARTICLE BODY outranks every generated field');
    expect(prompt).toContain('organizational or project-process debates');
    expect(prompt).toContain('generated practicalValue claims actionability');
  });

  it('preserves real implementation and incident stories when the source body contains concrete detail', async () => {
    const service = serviceWithResponses(
      '{"discoverFit":true,"protectFit":false,"protectEvidence":[],"preferredDirection":"discover"}',
    );
    const implementationAnalysis = {
      ...analysis,
      article: {
        ...analysis.article,
        title: 'Postgres incident: reducing lock contention with a reproducible index change',
        rawContent:
          'During the incident, the team reproduced lock contention with this query and reduced it by adding a partial index, then measured p95 latency before and after the change.',
      },
    };

    await service.classifyDirection(implementationAnalysis, ['databases'], ['Postgres']);
    const prompt = (service as any).openai.chat.completions.create.mock.calls[0][0].messages[0]
      .content;
    expect(prompt).toContain('Keep real incident reports, case studies, implementation stories');
    expect(prompt).toContain('SOURCE ARTICLE BODY itself contains their concrete mechanism');
  });
});

describe('AiDigestService Protect batch selection', () => {
  const nodeCves = Array.from({ length: 15 }, (_, index) => `CVE-2026-${String(3000 + index)}`);

  it('passes the complete batch and keeps one Redis ACL group representative plus a Node CVE item', async () => {
    const service = new AiDigestService();
    const create = jest.fn().mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              selections: [
                { articleId: 'redis-1', reason: 'Representative ACL security fix.' },
                { articleId: 'node-cve-1', reason: 'Actionable Node.js CVE.' },
              ],
            }),
          },
        },
      ],
    });
    (service as any).openai = { chat: { completions: { create } } };
    const candidates = [
      ...Array.from({ length: 6 }, (_, index) => ({
        articleId: `redis-${index + 1}`,
        title: `Redis ${7 + index}.2 fixes ACL authentication issue`,
        affectedTechnology: 'Redis',
        securityData: { cves: ['CVE-2026-1111'] },
        summary: 'The ACL authentication issue allows a crafted request to bypass checks.',
        sourceRole: 'vendor',
        classificationEvidence: [{ type: 'security', excerpt: 'CVE-2026-1111' }],
        relevanceScore: 80 - index,
      })),
      ...Array.from({ length: 3 }, (_, index) => ({
        articleId: `node-cve-${index + 1}`,
        title: `Node.js security release ${index + 22}`,
        affectedTechnology: 'Node.js',
        securityData: { cves: [`CVE-2026-222${index + 1}`] },
        summary: 'This release fixes an actionable security vulnerability.',
        sourceRole: 'vendor',
        classificationEvidence: [{ type: 'security', excerpt: `CVE-2026-222${index + 1}` }],
        relevanceScore: 95 - index,
      })),
      {
        articleId: 'strapi-release',
        title: 'Strapi feature release',
        affectedTechnology: 'Strapi',
        securityData: null,
        summary: 'A routine feature release.',
        sourceRole: 'vendor',
        classificationEvidence: [{ type: 'maintenance', excerpt: 'routine feature release' }],
        relevanceScore: 99,
      },
      {
        articleId: 'dokploy-release',
        title: 'Dokploy maintenance release',
        affectedTechnology: 'Dokploy',
        securityData: null,
        summary: 'A routine maintenance release.',
        sourceRole: 'vendor',
        classificationEvidence: [{ type: 'maintenance', excerpt: 'routine maintenance release' }],
        relevanceScore: 98,
      },
    ];

    await expect(service.selectProtectBatch(candidates, 3)).resolves.toEqual({
      articleIds: ['redis-1', 'node-cve-1'],
      reasons: {
        'redis-1': 'Representative ACL security fix.',
        'node-cve-1': 'Actionable Node.js CVE.',
      },
    });
    const prompt = create.mock.calls[0][0].messages[0].content as string;
    for (const candidate of candidates) expect(prompt).toContain(candidate.articleId);
    expect(prompt).toContain('Group publications that describe the same underlying CVE set');
    expect(prompt).toContain('securityData');
    expect(prompt).toContain('classificationEvidence');
  });

  it('deduplicates same-date CVE events across sources and technology labels', async () => {
    const service = new AiDigestService();
    (service as any).openai = {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    selections: [
                      { articleId: 'node-24', reason: 'Most complete Node security batch.' },
                      { articleId: 'node-22', reason: 'Same security batch.' },
                    ],
                  }),
                },
              },
            ],
          }),
        },
      },
    };
    const candidate = (
      articleId: string,
      cves: string[],
      technology: string,
      sourceId = 'node-source',
    ) => ({
      articleId,
      sourceId,
      publishedAt: '2026-12-09T12:00:00.000Z',
      title: `${technology} security release`,
      affectedTechnology: technology,
      securityData: { cves },
      summary: 'Security fixes.',
      sourceRole: 'vendor',
      classificationEvidence: [{ type: 'security' as const, excerpt: cves[0] }],
      relevanceScore: 90,
    });
    const node24 = candidate('node-24', [...nodeCves, 'CVE-2026-3999'], 'Node.js');
    const node22 = candidate('node-22', nodeCves, 'Node.js');
    const strapi = candidate('strapi', nodeCves, 'Strapi', 'strapi-source');
    const redis = candidate('redis', ['CVE-2026-4999'], 'Redis');

    await expect(service.selectProtectBatch([node24, node22, strapi, redis], 3)).resolves.toEqual(
      expect.objectContaining({ articleIds: ['node-24', 'redis'] }),
    );
  });

  it('preserves model order and fills slots after cross-source CVE dedupe', async () => {
    const service = new AiDigestService();
    (service as any).openai = {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    selections: [
                      { articleId: 'blog-copy', reason: 'Duplicate advisory.' },
                      { articleId: 'release', reason: 'Official release.' },
                    ],
                  }),
                },
              },
            ],
          }),
        },
      },
    };
    const makeCandidate = (articleId: string, cves: string[], publishedAt: string) => ({
      articleId,
      sourceId: articleId === 'blog-copy' ? 'blog' : 'vendor',
      publishedAt,
      title: articleId,
      affectedTechnology: articleId === 'blog-copy' ? 'Redis-compatible' : 'Redis',
      securityData: { cves },
      summary: 'Security fixes.',
      sourceRole: 'vendor',
      classificationEvidence: [{ type: 'security' as const, excerpt: cves[0] }],
      relevanceScore: 90,
    });
    const release = makeCandidate('release', ['CVE-2026-7000'], '2026-12-09T12:00:00.000Z');
    const blogCopy = makeCandidate('blog-copy', ['CVE-2026-7000'], '2026-12-10T12:00:00.000Z');
    const distinct = makeCandidate('distinct', ['CVE-2026-7001'], '2026-12-10T12:00:00.000Z');
    const later = makeCandidate('later', ['CVE-2026-7002'], '2026-12-10T12:00:00.000Z');

    await expect(
      service.selectProtectBatch([release, blogCopy, distinct, later], 3),
    ).resolves.toEqual(expect.objectContaining({ articleIds: ['blog-copy', 'distinct', 'later'] }));
  });
});
