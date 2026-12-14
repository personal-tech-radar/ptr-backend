import { ArticleSkipReason, ArticleStatus } from '../../articles/entities/article.entity';
import { readFileSync } from 'fs';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { AiAnalysisService } from './ai-analysis.service';
import { ArticleAnalysis } from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';

function openAiResponse(payload: unknown) {
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }] };
}

describe('analyze-article prompt contract', () => {
  const prompt = readFileSync(
    path.resolve(__dirname, '../instructions/analyze-article.md'),
    'utf8',
  );

  it.each([
    ['GCP connection-draining guide', 'a concrete implementation detail'],
    ['incident postmortem', 'incident lesson'],
    ['Redis agent-memory technical deep dive', 'implementation detail'],
  ])('keeps grounded %s eligible for Daily through the shared guidance', (_caseName, phrase) => {
    expect(prompt).toContain(phrase);
    expect(prompt).toContain('even when evergreen and also suitable for Weekly');
  });

  it('keeps low-value announcements and privileged vendor examples out of Daily guidance', () => {
    expect(prompt).toContain('vendor marketing');
    expect(prompt).toContain('event recap without implementation details');
    expect(prompt).toContain('routine release notes');
    expect(prompt).toContain('do not name a particular vendor/version as a privileged example');
    expect(prompt).not.toContain('Dokploy v0.31.9');
    expect(prompt).not.toContain('Dokploy v0.31.11');
  });

  it('requires immediately usable technical substance for Discover Daily inclusion', () => {
    expect(prompt).toContain(
      'Set shouldIncludeInDailyDigest true for Discover only when the source gives a concrete implementation detail, design pattern, incident lesson, technical case-study result, or immediately usable engineering decision',
    );
    expect(prompt).toContain(
      'project governance/process debate or vendor policy/risk statement without a technical mechanism is Weekly-only or neither',
    );
    expect(prompt).toContain(
      'do not turn project governance/process debate or vendor policy/risk statements into engineering actions without a stated technical mechanism',
    );
    expect(prompt).toContain(
      'Do not invent monitoring, validation, security controls, or follow-up steps absent from the source',
    );
  });

  it('requires source-grounded security-release actions without guessing scope or mitigations', () => {
    expect(prompt).toContain('actions supported by the supplied source as a whole');
    expect(prompt).toContain(
      'When an official security release names CVEs or concrete security fixes and shows an exact fixed version, require 1-2 actions',
    );
    expect(prompt).toContain(
      'Check your deployed [technology] version/major line against the official advisory',
    );
    expect(prompt).toContain('do not infer affected version ranges or extra mitigations');
    expect(prompt).toContain(
      'Do not invent monitoring, validation, security controls, or follow-up steps absent from the source',
    );
    expect(prompt).toContain('actions may be empty when the source supplies no concrete next step');
    expect(prompt).toContain(
      'Check your deployed [technology] version/major line against the official advisory. Plan upgrade to exactly [version named in source] if applicable.',
    );
    expect(prompt).toContain('older than 8.12.2');
    expect(prompt).toContain('before 24.24.0');
    expect(prompt).toContain('24.24.0 or later');
    expect(prompt).toContain('24.24.0 and newer');
    expect(prompt).toContain(
      'For an official security release containing a concrete CVE or security-fix excerpt, protectContent MUST be non-null with 1-3 exact evidence excerpts copied byte-for-byte from the supplied source',
    );
    expect(prompt).toContain('do not emit null merely because the version is unfamiliar');
  });
});

describe('AiAnalysisService', () => {
  let service: AiAnalysisService;

  const articleId = 'article-1';
  const article = {
    id: articleId,
    title: 'A test article',
    url: 'https://example.com/a',
    author: 'Jane Doe',
    summaryFromFeed: 'A summary',
    publishedAt: new Date(),
    status: ArticleStatus.PENDING_ANALYSIS,
  };

  const mockAnalysisRepo = {
    findOne: jest.fn(),
    create: jest.fn((data: unknown) => data),
    save: jest.fn(),
  };

  const mockArticlesService = {
    findOne: jest.fn(),
    updateStatus: jest.fn().mockResolvedValue(undefined),
  };

  const mockResolverService = {
    resolve: jest.fn(),
    resolveExisting: jest.fn(),
    resolveExistingExact: jest.fn(),
  };

  const mockManager = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((_entity: unknown, data: unknown) => data),
    save: jest.fn((_entity: unknown, data: unknown) => Promise.resolve(data)),
    delete: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue(undefined),
  };

  const mockDataSource = {
    transaction: jest.fn((cb: (manager: unknown) => unknown) => cb(mockManager)),
  };

  const mockOpenAi = {
    chat: { completions: { create: jest.fn() } },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockArticlesService.findOne.mockResolvedValue(article);
    mockManager.findOne.mockResolvedValue(null);
    mockResolverService.resolveExistingExact.mockResolvedValue(null);

    service = new AiAnalysisService(
      mockAnalysisRepo as any,
      mockArticlesService as any,
      mockResolverService as any,
      { findAllActive: jest.fn().mockResolvedValue([]) } as any,
      { increment: jest.fn() } as any,
      mockDataSource as any,
    );
    (service as any).openai = mockOpenAi;
  });

  function mockPreScreen(isPotentiallyRelevant: boolean, shortReason = 'reason') {
    mockOpenAi.chat.completions.create.mockResolvedValueOnce(
      openAiResponse({ isEnglish: true, isPotentiallyRelevant, shortReason }),
    );
  }

  function mockFullAnalysis(overrides: Record<string, unknown> = {}) {
    mockOpenAi.chat.completions.create.mockResolvedValueOnce(
      openAiResponse({
        shortSummary: 'summary',
        whyItMatters: 'matters',
        practicalValue: 'value',
        tags: ['tag'],
        relevanceScore: 80,
        qualityScore: 70,
        materialType: 'tutorial',
        urgencyScore: 40,
        evergreen: true,
        breakingChanges: false,
        releaseData: null,
        securityData: null,
        technologySignals: [],
        interestSignals: [],
        shouldIncludeInDailyDigest: true,
        shouldIncludeInWeeklyDigest: false,
        ...overrides,
      }),
    );
  }

  describe('analyzeArticle — Stage 1 (pre-screen)', () => {
    it('skips a future-dated article before calling OpenAI', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        publishedAt: new Date(Date.now() + 86400000),
      });

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.SKIPPED,
        ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE,
      );
    });

    it('skips an article older than the 168h analysis window before calling OpenAI', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        publishedAt: new Date(Date.now() - 169 * 60 * 60 * 1000),
      });

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.SKIPPED,
        ArticleSkipReason.PUBLICATION_DATE_TOO_OLD,
      );
    });

    it('skips a non-English article before full analysis', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockOpenAi.chat.completions.create.mockResolvedValueOnce(
        openAiResponse({
          isEnglish: false,
          isPotentiallyRelevant: true,
          shortReason: 'other language',
        }),
      );

      await service.analyzeArticle(articleId);

      expect(mockAnalysisRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ preScreenIsRelevant: false, preScreenReason: 'non_english' }),
      );
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.SKIPPED,
      );
      expect(mockOpenAi.chat.completions.create).toHaveBeenCalledTimes(1);
    });

    it('logs safe provider context without credential fragments on authentication failure', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockOpenAi.chat.completions.create.mockRejectedValueOnce(
        Object.assign(
          new Error('Incorrect API key provided: sk-proj-************************X9MA.'),
          { status: 401 },
        ),
      );
      const loggerError = jest.spyOn(Logger.prototype, 'error').mockImplementation();

      await service.analyzeArticle(articleId);

      expect(loggerError).toHaveBeenCalledWith(
        expect.stringContaining(
          '"provider":"openai","providerStatus":401,"retryable":false,"requestContext":"pre-analysis"',
        ),
        expect.not.stringContaining('X9MA'),
      );
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.FAILED,
      );
    });

    it('stops after Stage 1 and never runs Stage 2 when the article is not relevant', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockAnalysisRepo.save.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: false,
        fullAnalysisAt: null,
      });
      mockPreScreen(false, 'not relevant');

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).toHaveBeenCalledTimes(1);
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.SKIPPED,
      );
    });

    it('accepts a taxonomy-relevant article even when no legacy stream fits', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockAnalysisRepo.save.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: null,
      });
      mockPreScreen(true, 'Matches Kubernetes');
      mockFullAnalysis();

      await service.analyzeArticle(articleId);

      const preScreenCalls = mockOpenAi.chat.completions.create.mock.calls as unknown as Array<
        [{ messages: { content: string }[] }]
      >;
      const preScreenRequest = preScreenCalls[0][0];
      expect(preScreenRequest.messages[1].content).not.toContain('Supported streams:');
      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({ shortSummary: 'summary' }),
      );
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.ANALYZED,
      );
    });

    it('runs Stage 2 and populates the analysis row when the article passes pre-screen', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockAnalysisRepo.save.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: null,
      });
      mockPreScreen(true);
      mockFullAnalysis();
      await service.analyzeArticle(articleId);

      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          shortSummary: 'summary',
          longSummary: 'summary',
          relevanceScore: 80,
          qualityScore: 70,
          finalScore: 80 * 0.6 + 70 * 0.4,
          materialType: 'tutorial',
          fullAnalysisAt: expect.any(Date),
        }),
      );
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.ANALYZED,
      );
    });
  });

  it('rejects substantive English security news without a taxonomy match', async () => {
    mockAnalysisRepo.findOne.mockResolvedValue(null);
    mockAnalysisRepo.save.mockResolvedValue({
      id: 'aa-security',
      articleId,
      preScreenIsRelevant: false,
      fullAnalysisAt: null,
    });
    mockPreScreen(false, 'Security report has no selected taxonomy match');

    Reflect.set(
      service,
      'preAnalysisPromptTemplate',
      'Accept only an exact supplied taxonomy match; reject security news without one.',
    );
    await service.analyzeArticle(articleId);

    const firstRequest = mockOpenAi.chat.completions.create.mock.calls[0]?.[0] as unknown as {
      messages: Array<{ content: string }>;
    };
    expect(firstRequest.messages[0].content).toContain('exact supplied taxonomy match');
    expect(firstRequest.messages[1].content).toContain('Technologies:');
    expect(mockDataSource.transaction).not.toHaveBeenCalled();
    expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.SKIPPED);
  });

  it('keeps an English but non-substantive security mention out of full analysis', async () => {
    mockAnalysisRepo.findOne.mockResolvedValue(null);
    mockAnalysisRepo.save.mockResolvedValue({
      id: 'aa-marketing',
      articleId,
      preScreenIsRelevant: false,
      fullAnalysisAt: null,
    });
    mockPreScreen(false, 'Generic security marketing claim without technical evidence');

    await service.analyzeArticle(articleId);

    expect(mockOpenAi.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(mockDataSource.transaction).not.toHaveBeenCalled();
    expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.SKIPPED);
  });

  describe('analyzeArticle — idempotent resume', () => {
    it('skips Stage 2 entirely when the existing row already has fullAnalysisAt set', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: new Date(),
      });

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).not.toHaveBeenCalled();
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.ANALYZED,
      );
    });

    it('stops without Stage 2 when the existing row already failed pre-screen', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: false,
        fullAnalysisAt: null,
      });

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).not.toHaveBeenCalled();
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('resumes into Stage 2 when the existing row passed pre-screen but was never fully analyzed', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: null,
      });
      mockFullAnalysis();

      await service.analyzeArticle(articleId);

      expect(mockOpenAi.chat.completions.create).toHaveBeenCalledTimes(1);
      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('analyzeArticle — 23505 race on Stage 1 insert', () => {
    it('resumes Stage 2 from the racing row when it is relevant and not yet fully analyzed', async () => {
      mockAnalysisRepo.findOne
        .mockResolvedValueOnce(null) // initial lookup: nothing yet
        .mockResolvedValueOnce({
          id: 'aa-1',
          articleId,
          preScreenIsRelevant: true,
          fullAnalysisAt: null,
        }); // re-fetch after the unique violation
      mockPreScreen(true);
      mockAnalysisRepo.save.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: '23505' }),
      );
      mockFullAnalysis();

      await service.analyzeArticle(articleId);

      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it('marks ANALYZED without Stage 2 when the racing row is already fully analyzed', async () => {
      mockAnalysisRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: new Date(),
      });
      mockPreScreen(true);
      mockAnalysisRepo.save.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: '23505' }),
      );

      await service.analyzeArticle(articleId);

      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.ANALYZED,
      );
    });
  });

  describe('preAnalyzeArticle', () => {
    it('returns the existing row without calling OpenAI when one already exists', async () => {
      const existing = { id: 'aa-1', articleId, preScreenIsRelevant: true };
      mockAnalysisRepo.findOne.mockResolvedValue(existing);

      const result = await service.preAnalyzeArticle(articleId);

      expect(result).toEqual(existing);
      expect(mockOpenAi.chat.completions.create).not.toHaveBeenCalled();
      expect(mockArticlesService.findOne).not.toHaveBeenCalled();
    });

    it('creates a pre-screen-only row when none exists yet', async () => {
      mockAnalysisRepo.findOne.mockResolvedValue(null);
      mockPreScreen(true, 'looks relevant');
      const saved = { id: 'aa-1', articleId, preScreenIsRelevant: true };
      mockAnalysisRepo.save.mockResolvedValue(saved);

      const result = await service.preAnalyzeArticle(articleId);

      expect(result).toEqual(saved);
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('returns the racing row on a 23505 unique violation', async () => {
      mockAnalysisRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'aa-1', articleId, preScreenIsRelevant: true });
      mockPreScreen(true);
      mockAnalysisRepo.save.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: '23505' }),
      );

      const result = await service.preAnalyzeArticle(articleId);

      expect(result).toEqual({ id: 'aa-1', articleId, preScreenIsRelevant: true });
    });
  });

  describe('technology/interest signal resolution', () => {
    beforeEach(() => {
      mockAnalysisRepo.findOne.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: null,
      });
    });

    it('creates an ArticleTechnologyInterest link for a matched signal', async () => {
      mockFullAnalysis({ technologySignals: ['Kubernetes'], interestSignals: [] });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce({ id: 'ti-1' });

      await service.analyzeArticle(articleId);

      expect(mockResolverService.resolveExistingExact).toHaveBeenCalledWith(
        TechnologyInterestKind.TECHNOLOGY,
        'Kubernetes',
      );
      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleTechnologyInterest,
        expect.objectContaining({ articleId, technologyInterestId: 'ti-1' }),
      );
    });

    it('replaces obsolete taxonomy links transactionally on successful re-analysis', async () => {
      mockFullAnalysis({ technologySignals: ['NewSignal'], interestSignals: [] });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce({ id: 'ti-new' });

      await service.analyzeArticle(articleId);

      expect(mockManager.delete).toHaveBeenCalledWith(ArticleTechnologyInterest, { articleId });
      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleTechnologyInterest,
        expect.objectContaining({ articleId, technologyInterestId: 'ti-new' }),
      );
    });

    it('keeps existing taxonomy links untouched when re-analysis fails before the transaction', async () => {
      mockFullAnalysis({ technologySignals: ['NewSignal'], interestSignals: [] });
      mockResolverService.resolveExistingExact.mockRejectedValueOnce(
        new Error('resolver unavailable'),
      );

      await service.analyzeArticle(articleId);

      expect(mockManager.delete).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.FAILED,
      );
    });

    it('drops an unmatched signal silently, never calling resolve()/create', async () => {
      mockFullAnalysis({ technologySignals: ['SomeBrandNewTool'], interestSignals: [] });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce(null);

      await service.analyzeArticle(articleId);

      expect(mockResolverService.resolve).not.toHaveBeenCalled();
      expect(mockManager.save).not.toHaveBeenCalledWith(
        ArticleTechnologyInterest,
        expect.anything(),
      );
    });

    it('uses exact or alias-only resolution and does not fall back to fuzzy similarity', async () => {
      mockFullAnalysis({ technologySignals: ['ExpressJS'], interestSignals: [] });
      mockResolverService.resolveExisting.mockResolvedValueOnce({ id: 'fuzzy-match' });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce(null);

      await service.analyzeArticle(articleId);

      expect(mockResolverService.resolveExistingExact).toHaveBeenCalledWith(
        TechnologyInterestKind.TECHNOLOGY,
        'ExpressJS',
      );
      expect(mockResolverService.resolveExisting).not.toHaveBeenCalled();
      expect(mockManager.save).not.toHaveBeenCalledWith(
        ArticleTechnologyInterest,
        expect.anything(),
      );
    });
  });

  describe('Discover/Protect analysis contract', () => {
    beforeEach(() => {
      mockAnalysisRepo.findOne.mockResolvedValue({
        id: 'aa-1',
        articleId,
        preScreenIsRelevant: true,
        fullAnalysisAt: null,
      });
    });

    it('does not write legacy stream classification during article analysis', async () => {
      mockFullAnalysis();

      await service.analyzeArticle(articleId);

      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it('persists the display headline, canonical technology, and grounded Protect content', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: 'ExpressJS vulnerability allows remote code execution',
        rawContent: 'Upgrade ExpressJS and rotate credentials after remote code execution.',
      });
      mockFullAnalysis({
        displayHeadline: 'ExpressJS vulnerability requires an upgrade',
        affectedTechnology: 'ExpressJS',
        technologySignals: ['ExpressJS'],
        protectContent: {
          summary: 'The vulnerability may allow remote code execution.',
          evidence: ['remote code execution'],
          actions: ['Upgrade ExpressJS and rotate credentials'],
        },
      });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce({
        id: 'technology-express',
        name: 'Express.js',
      });
      mockResolverService.resolveExistingExact.mockResolvedValueOnce({
        id: 'technology-express',
        name: 'Express.js',
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          displayHeadline: 'ExpressJS vulnerability requires an upgrade',
          affectedTechnology: 'Express.js',
          protectContent: {
            summary: 'The vulnerability may allow remote code execution.',
            evidence: ['remote code execution'],
            actions: ['Upgrade ExpressJS and rotate credentials'],
          },
        }),
      );
    });

    it.each([
      ['a signed tag', 'The release includes a signed tag.'],
      ['a release cut', 'The release was cut from the stable branch.'],
      ['an absent advisory', 'No security advisory or vulnerability was found.'],
      ['a routine changelog', 'This routine changelog lists dependency and documentation updates.'],
      ['a documentation fix', 'Fix documentation typos in the installation guide.'],
      ['a UI fix', 'Fix the dashboard UI spacing on mobile.'],
      ['a typo fix', 'Fix a typo in the release notes.'],
    ])('persists null Protect content for %s without a positive issue', async (_label, source) => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        protectContent: {
          summary: source,
          evidence: [source],
          actions: [],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({ protectContent: null }),
      );
    });

    it.each([
      'fix(mongo): keep replica set containers running',
      'fix(traefik): reconnect isolated networks',
      'Strapi fails to boot after the configuration change',
      'update domino to prevent CSS property injection',
    ])('keeps consequential reliability evidence for %s', async (source) => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        protectContent: {
          summary: source,
          evidence: [source],
          actions: [],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: expect.objectContaining({ evidence: [source] }),
        }),
      );
    });

    it('keeps the Angular CSS injection fix without requiring a CVE', async () => {
      const source = 'update domino to prevent CSS property injection';
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Angular 22.3.3',
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        securityData: null,
        protectContent: { summary: source, evidence: [source], actions: [] },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: expect.objectContaining({ evidence: [source] }),
        }),
      );
    });

    it('keeps concrete Protect evidence when metadata boilerplate shares the excerpt', async () => {
      const source = 'The signed release fixes a vulnerability affecting HTTP/2 clients.';
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        protectContent: {
          summary: source,
          evidence: [source],
          actions: [],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: expect.objectContaining({ evidence: [source] }),
        }),
      );
    });

    it('keeps High security-release evidence with composite raw severity', async () => {
      const source =
        'This is a security release. CVE-2026-1234: http2: keep FileHandle alive during in-flight reads — High.';
      const evidence = 'http2: keep FileHandle alive during in-flight reads — High';
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Node.js 26.15.0 security release',
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        materialType: 'release_notes',
        releaseData: { version: '26.15.0' },
        securityData: { cve: ['CVE-2026-1234'], severity: 'high and medium' },
        protectContent: {
          summary: evidence,
          evidence: [evidence],
          actions: [],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: expect.objectContaining({ evidence: [evidence] }),
        }),
      );
    });

    it('rejects High security evidence without a nearby CVE point', async () => {
      const source =
        'This is a security release. CVE-2026-1234 affects Node.js. The release notes also list package metadata, platform notes, dependency updates, documentation changes, UI adjustments, and routine entries. High severity issues are listed below in the release notes.';
      const evidence = 'High severity issues are listed below in the release notes';
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Node.js 26.15.0 security release',
        summaryFromFeed: source,
        rawContent: source,
      });
      mockFullAnalysis({
        materialType: 'release_notes',
        releaseData: { version: '26.15.0' },
        securityData: { cve: ['CVE-2026-1234'], severity: 'high and medium' },
        protectContent: { summary: evidence, evidence: [evidence], actions: [] },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({ protectContent: null }),
      );
    });

    it('persists the affected technology selected by analysis only when it is article-linked', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Angular and React security update',
        summaryFromFeed: 'A React vulnerability affects applications using Angular and React.',
        rawContent:
          'Update React to address the vulnerability. Review React and update dependencies.',
      });
      mockFullAnalysis({
        affectedTechnology: 'React',
        technologySignals: ['Angular', 'React'],
      });
      mockResolverService.resolveExistingExact.mockImplementation(
        async (_kind: TechnologyInterestKind, name: string) => {
          if (name === 'Angular') return { id: 'technology-angular', name: 'Angular' };
          if (name === 'React') return { id: 'technology-react', name: 'React' };
          return null;
        },
      );

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({ affectedTechnology: 'React' }),
      );
      expect(mockResolverService.resolveExistingExact).toHaveBeenCalledWith(
        TechnologyInterestKind.TECHNOLOGY,
        'React',
      );
    });

    it('does not mark a routine non-breaking release as digest material', async () => {
      mockFullAnalysis({
        materialType: 'release_notes',
        releaseData: { version: '1.2.3' },
        breakingChanges: false,
        urgencyScore: 20,
        shouldIncludeInDailyDigest: true,
        shouldIncludeInWeeklyDigest: true,
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          shouldIncludeInDailyDigest: false,
          shouldIncludeInWeeklyDigest: false,
        }),
      );
    });

    it('preserves a readable Protect summary and source-grounded actions', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: 'A vulnerability affects React applications.',
        rawContent:
          'Update React to address the vulnerability. Review React and update dependencies.',
      });
      mockFullAnalysis({
        protectContent: {
          summary: 'The vulnerability may affect applications.',
          evidence: ['vulnerability affects React'],
          actions: ['Review React and update dependencies'],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: {
            summary: 'The vulnerability may affect applications.',
            evidence: ['vulnerability affects React'],
            actions: ['Review React and update dependencies'],
          },
        }),
      );
    });

    it('preserves a paraphrased security summary and natural version actions', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Redis 7.2.6 security release',
        summaryFromFeed: 'Redis 7.2.6 fixes CVE-2026-1234 affecting ACL authentication.',
        rawContent:
          'Security release Redis 7.2.6 fixes CVE-2026-1234 affecting ACL authentication.',
      });
      mockFullAnalysis({
        materialType: 'release_notes',
        releaseData: { version: '7.2.6' },
        securityData: { cve: ['CVE-2026-1234'], severity: 'high' },
        protectContent: {
          summary: 'Redis fixes an ACL authentication vulnerability in this security release.',
          evidence: ['CVE-2026-1234'],
          actions: [
            'Check the deployed Redis major line against the advisory.',
            'Plan an upgrade to Redis 7.2.6.',
            'Rotate every credential and enable monitoring.',
          ],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: {
            summary: 'Redis fixes an ACL authentication vulnerability in this security release.',
            evidence: ['CVE-2026-1234'],
            actions: [
              'Check the deployed Redis major line against the advisory.',
              'Plan an upgrade to Redis 7.2.6.',
            ],
          },
        }),
      );
    });

    it('preserves Redis security-release actions without a CVE identifier', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        title: 'Redis 8.12.2',
        summaryFromFeed: 'Update urgency: SECURITY',
        rawContent: 'Redis 8.12.2 includes Security fixes for high-severity issues.',
      });
      mockFullAnalysis({
        materialType: 'release_notes',
        releaseData: { version: '8.12.2' },
        securityData: { severity: 'high' },
        protectContent: {
          summary: 'Redis 8.12.2 contains security fixes.',
          evidence: ['Security fixes'],
          actions: [
            'Check your deployed Redis version against the official 8.12.2 release.',
            'Plan upgrade to exactly 8.12.2.',
            'Enable monitoring and rotate every credential.',
          ],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: {
            summary: 'Redis 8.12.2 contains security fixes.',
            evidence: ['Security fixes'],
            actions: [
              'Check your deployed Redis version against the official 8.12.2 release.',
              'Plan upgrade to exactly 8.12.2.',
            ],
          },
        }),
      );
    });

    it('keeps invented Protect content null when no exact evidence is supplied', async () => {
      mockArticlesService.findOne.mockResolvedValue({
        ...article,
        summaryFromFeed: 'A vulnerability affects React applications.',
        rawContent: 'A vulnerability affects React applications.',
      });
      mockFullAnalysis({
        protectContent: {
          summary: 'A separate issue requires rotating every credential.',
          evidence: ['CVE-2026-9999'],
          actions: ['Rotate every credential.'],
        },
      });

      await service.analyzeArticle(articleId);

      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleAnalysis,
        expect.objectContaining({
          protectContent: null,
        }),
      );
    });
  });
});
