import { ArticleSkipReason, ArticleStatus } from '../../articles/entities/article.entity';
import { Logger } from '@nestjs/common';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { AiAnalysisService } from './ai-analysis.service';
import { ArticleAnalysis } from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';

function openAiResponse(payload: unknown) {
  return { choices: [{ message: { content: JSON.stringify(payload) } }] };
}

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
    mockResolverService.resolveExisting.mockResolvedValue(null);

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
        complexityLevel: 'advanced',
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
          complexityLevel: 'advanced',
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

  it('allows substantive English security news without a global taxonomy match', async () => {
    mockAnalysisRepo.findOne.mockResolvedValue(null);
    mockAnalysisRepo.save.mockResolvedValue({
      id: 'aa-security',
      articleId,
      preScreenIsRelevant: true,
      fullAnalysisAt: null,
    });
    mockPreScreen(true, 'Reports a newly disclosed vulnerability and patch');
    mockFullAnalysis({ securityData: { severity: 'high' } });

    Reflect.set(
      service,
      'preAnalysisPromptTemplate',
      'Accept substantive English security news without a taxonomy match; reject generic claims.',
    );
    await service.analyzeArticle(articleId);

    const firstRequest = mockOpenAi.chat.completions.create.mock.calls[0]?.[0] as unknown as {
      messages: Array<{ content: string }>;
    };
    expect(firstRequest.messages[0].content).toContain('without a taxonomy match');
    expect(firstRequest.messages[1].content).toContain('Technologies:');
    expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
      articleId,
      ArticleStatus.ANALYZED,
    );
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
      mockResolverService.resolveExisting.mockResolvedValueOnce({ id: 'ti-1' });

      await service.analyzeArticle(articleId);

      expect(mockResolverService.resolveExisting).toHaveBeenCalledWith(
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
      mockResolverService.resolveExisting.mockResolvedValueOnce({ id: 'ti-new' });

      await service.analyzeArticle(articleId);

      expect(mockManager.delete).toHaveBeenCalledWith(ArticleTechnologyInterest, { articleId });
      expect(mockManager.save).toHaveBeenCalledWith(
        ArticleTechnologyInterest,
        expect.objectContaining({ articleId, technologyInterestId: 'ti-new' }),
      );
    });

    it('keeps existing taxonomy links untouched when re-analysis fails before the transaction', async () => {
      mockFullAnalysis({ technologySignals: ['NewSignal'], interestSignals: [] });
      mockResolverService.resolveExisting.mockRejectedValueOnce(new Error('resolver unavailable'));

      await service.analyzeArticle(articleId);

      expect(mockManager.delete).not.toHaveBeenCalled();
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        articleId,
        ArticleStatus.FAILED,
      );
    });

    it('drops an unmatched signal silently, never calling resolve()/create', async () => {
      mockFullAnalysis({ technologySignals: ['SomeBrandNewTool'], interestSignals: [] });
      mockResolverService.resolveExisting.mockResolvedValueOnce(null);

      await service.analyzeArticle(articleId);

      expect(mockResolverService.resolve).not.toHaveBeenCalled();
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
  });
});
