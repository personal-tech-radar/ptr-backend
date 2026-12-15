import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import * as path from 'path';
import { ArticleSkipReason, ArticleStatus } from '../../articles/entities/article.entity';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { ArticleAnalysis, ContentClassification } from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';
import { AiAnalysisService } from './ai-analysis.service';

function response(payload: unknown) {
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }] };
}

describe('analyze-article prompt contract', () => {
  const prompt = readFileSync(
    path.resolve(__dirname, '../instructions/analyze-article.md'),
    'utf8',
  );
  it('documents the single full analysis contract and semantic classification', () => {
    expect(prompt).toContain('contentClassification');
    expect(prompt).toContain('technologySignals');
    expect(prompt).toContain('interestSignals');
    expect(prompt).toContain('A short text, a technical opinion or discussion');
    expect(prompt).not.toContain('shouldIncludeInDailyDigest');
    expect(prompt).not.toContain('evergreen');
  });
});

describe('AiAnalysisService', () => {
  const articleId = 'article-1';
  const article = {
    id: articleId,
    title: 'A test article',
    url: 'https://example.com/a',
    author: 'Jane Doe',
    summaryFromFeed: 'A summary about Kubernetes',
    rawContent: 'Full article text about Kubernetes and implementation.',
    publishedAt: new Date(),
    status: ArticleStatus.PENDING_ANALYSIS,
  };
  const analysisRepo = {
    findOne: jest.fn(),
    create: jest.fn((data: unknown) => data),
    save: jest.fn(),
  };
  const articles = { findOne: jest.fn(), updateStatus: jest.fn().mockResolvedValue(undefined) };
  const resolver = {
    resolve: jest.fn(),
    resolveExisting: jest.fn(),
    resolveExistingExact: jest.fn(),
  };
  const manager = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((_e: unknown, data: unknown) => data),
    save: jest.fn((_e: unknown, data: unknown) => Promise.resolve(data)),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const dataSource = { transaction: jest.fn((cb: (manager: unknown) => unknown) => cb(manager)) };
  const openai = { chat: { completions: { create: jest.fn() } } };
  const taxonomy = [
    { name: 'Kubernetes', aliases: [], kind: TechnologyInterestKind.TECHNOLOGY },
    { name: 'ExpressJS', aliases: ['Express.js'], kind: TechnologyInterestKind.TECHNOLOGY },
    { name: 'Redis', aliases: [], kind: TechnologyInterestKind.TECHNOLOGY },
    { name: 'databases', aliases: [], kind: TechnologyInterestKind.INTEREST },
  ];
  let service: AiAnalysisService;

  const full = (overrides: Record<string, unknown> = {}) => ({
    isEnglish: true,
    displayHeadline: 'Kubernetes implementation',
    affectedTechnology: null,
    shortSummary: 'A useful summary',
    longSummary: 'A grounded long summary',
    whyItMatters: 'It matters operationally.',
    practicalValue: 'Apply the described implementation.',
    protectContent: null,
    tags: ['kubernetes'],
    relevanceScore: 80,
    qualityScore: 70,
    materialType: 'tutorial',
    urgencyScore: 40,
    breakingChanges: false,
    releaseData: null,
    securityData: null,
    technologySignals: ['Kubernetes'],
    interestSignals: [],
    contentClassification: ContentClassification.DISCOVER,
    ...overrides,
  });
  beforeEach(() => {
    jest.clearAllMocks();
    openai.chat.completions.create.mockReset();
    articles.findOne.mockResolvedValue(article);
    analysisRepo.findOne.mockResolvedValue(null);
    resolver.resolveExistingExact.mockResolvedValue(null);
    service = new AiAnalysisService(
      analysisRepo as any,
      articles as any,
      resolver as any,
      { findAllActive: jest.fn().mockResolvedValue(taxonomy) } as any,
      { increment: jest.fn() } as any,
      dataSource as any,
    );
    (service as any).openai = openai;
    (service as any).systemPrompt = 'test system prompt';
  });

  it.each([
    ['future', new Date(Date.now() + 86400000), ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE],
    [
      'old',
      new Date(Date.now() - 169 * 60 * 60 * 1000),
      ArticleSkipReason.PUBLICATION_DATE_TOO_OLD,
    ],
  ])('skips %s articles before the single provider call', async (_label, publishedAt, reason) => {
    articles.findOne.mockResolvedValue({ ...article, publishedAt });
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).not.toHaveBeenCalled();
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.SKIPPED, reason);
  });

  it('persists a valid non-English rejection from the one full-analysis call', async () => {
    openai.chat.completions.create.mockResolvedValueOnce(
      response(
        full({
          isEnglish: false,
          contentClassification: ContentClassification.REJECTED,
          technologySignals: [],
          interestSignals: [],
        }),
      ),
    );
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(manager.save).toHaveBeenCalledWith(
      ArticleAnalysis,
      expect.objectContaining({
        isEnglish: false,
        contentClassification: ContentClassification.REJECTED,
      }),
    );
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.REJECTED);
  });

  it('falls back from whitespace raw content to the feed summary', async () => {
    articles.findOne.mockResolvedValue({
      ...article,
      rawContent: '   ',
      summaryFromFeed: 'Feed summary',
    });
    openai.chat.completions.create.mockResolvedValueOnce(response(full()));

    await service.analyzeArticle(articleId);

    const request = JSON.parse(
      openai.chat.completions.create.mock.calls[0][0].messages[1].content,
    );
    expect(request.article.text).toBe('Feed summary');
  });

  it('preserves non-empty raw content bytes in the provider request', async () => {
    const rawContent = '  Raw content with surrounding bytes.\n';
    articles.findOne.mockResolvedValue({ ...article, rawContent });
    openai.chat.completions.create.mockResolvedValueOnce(response(full()));

    await service.analyzeArticle(articleId);

    const request = JSON.parse(
      openai.chat.completions.create.mock.calls[0][0].messages[1].content,
    );
    expect(request.article.text).toBe(rawContent);
  });

  it('marks an article with no usable content failed without calling the provider', async () => {
    articles.findOne.mockResolvedValue({ ...article, rawContent: ' \n ', summaryFromFeed: '\t' });

    await expect(service.analyzeArticle(articleId)).rejects.toThrow('has no content');

    expect(openai.chat.completions.create).not.toHaveBeenCalled();
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.FAILED);
  });

  it('persists a valid rejected classification as a terminal negative result', async () => {
    openai.chat.completions.create.mockResolvedValueOnce(
      response(
        full({
          contentClassification: ContentClassification.REJECTED,
          technologySignals: [],
          interestSignals: [],
        }),
      ),
    );
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.REJECTED);
  });

  it('persists the complete result, links exact taxonomy signals, and replaces old links transactionally', async () => {
    resolver.resolveExistingExact.mockImplementation(
      async (kind: TechnologyInterestKind, name: string) =>
        kind === TechnologyInterestKind.TECHNOLOGY && name === 'Kubernetes'
          ? { id: 'tech-1', name: 'Kubernetes' }
          : null,
    );
    openai.chat.completions.create.mockResolvedValueOnce(
      response(full({ technologySignals: ['Kubernetes'], interestSignals: [] })),
    );
    await service.analyzeArticle(articleId);
    expect(manager.delete).toHaveBeenCalledWith(ArticleTechnologyInterest, { articleId });
    expect(manager.save).toHaveBeenCalledWith(
      ArticleAnalysis,
      expect.objectContaining({
        displayHeadline: 'Kubernetes implementation',
        longSummary: 'A grounded long summary',
        finalScore: 76,
        contentClassification: ContentClassification.DISCOVER,
        fullAnalysisAt: expect.any(Date),
      }),
    );
    expect(manager.save).toHaveBeenCalledWith(
      ArticleTechnologyInterest,
      expect.objectContaining({ articleId, technologyInterestId: 'tech-1' }),
    );
  });

  it('finalizes an invalid taxonomy signal as a failed analysis without retry', async () => {
    openai.chat.completions.create.mockResolvedValueOnce(
      response(full({ technologySignals: ['UnknownTool'] })),
    );
    await expect(service.analyzeArticle(articleId)).rejects.toThrow(
      'Article full analysis failed: article-1',
    );
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.FAILED);
  });

  it('persists supported paraphrased Protect evidence without source quotation matching', async () => {
    openai.chat.completions.create.mockResolvedValueOnce(
      response(
        full({
          affectedTechnology: 'Redis',
          technologySignals: ['Redis'],
          contentClassification: ContentClassification.PROTECT,
          materialType: 'release_notes',
          protectContent: {
            summary: 'Redis fixes an authentication bypass.',
            evidence: [
              'The security update closes a flaw that could let attackers bypass login checks.',
            ],
            actions: ['Plan the upgrade to the named release.'],
          },
        }),
      ),
    );
    articles.findOne.mockResolvedValue({
      ...article,
      rawContent: 'This Redis security update fixes an authentication bypass vulnerability.',
    });
    resolver.resolveExistingExact.mockResolvedValue({ id: 'redis', name: 'Redis' });
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(manager.save).toHaveBeenCalledWith(
      ArticleAnalysis,
      expect.objectContaining({
        protectContent: {
          summary: 'Redis fixes an authentication bypass.',
          evidence: [
            'The security update closes a flaw that could let attackers bypass login checks.',
          ],
          actions: ['Plan the upgrade to the named release.'],
        },
      }),
    );
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.ANALYZED);
    expect(articles.updateStatus).not.toHaveBeenCalledWith(articleId, ArticleStatus.FAILED);
  });

  it('uses one bounded contiguous prefix only after a context-length failure', async () => {
    const text = `${'source code and implementation '.repeat(10000)}END-MARKER`;
    articles.findOne.mockResolvedValue({ ...article, rawContent: text });
    openai.chat.completions.create
      .mockRejectedValueOnce(
        Object.assign(new Error('maximum context length is 100000 tokens'), {
          code: 'context_length_exceeded',
        }),
      )
      .mockResolvedValueOnce(response(full()));
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(2);
    const first = JSON.parse(openai.chat.completions.create.mock.calls[0][0].messages[1].content);
    const second = JSON.parse(openai.chat.completions.create.mock.calls[1][0].messages[1].content);
    expect(first.article.text).toBe(text);
    expect(second.contentTruncated).toBe(true);
    expect(text.startsWith(second.article.text)).toBe(true);
    expect(second.article.text).not.toContain('END-MARKER');
  });

  it('does not retry malformed required output and records failure', async () => {
    openai.chat.completions.create.mockResolvedValueOnce(response({ isEnglish: true }));
    await expect(service.analyzeArticle(articleId)).rejects.toThrow(
      'Article full analysis failed: article-1',
    );
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.FAILED);
  });

  it('is idempotent for a completed valid or rejected analysis and refreshes invalidated rows', async () => {
    analysisRepo.findOne.mockResolvedValueOnce({
      articleId,
      fullAnalysisAt: new Date(),
      invalidatedAt: null,
      contentClassification: ContentClassification.REJECTED,
      isEnglish: true,
    });
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).not.toHaveBeenCalled();
    expect(articles.updateStatus).toHaveBeenCalledWith(articleId, ArticleStatus.REJECTED);
    analysisRepo.findOne.mockResolvedValueOnce({
      articleId,
      fullAnalysisAt: new Date(),
      invalidatedAt: new Date(),
      contentClassification: ContentClassification.DISCOVER,
      isEnglish: true,
    });
    openai.chat.completions.create.mockResolvedValueOnce(response(full()));
    await service.analyzeArticle(articleId);
    expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  it('sanitizes credential fragments in provider error logs', async () => {
    openai.chat.completions.create.mockRejectedValueOnce(
      Object.assign(new Error('Incorrect API key sk-proj-SECRET123'), { status: 401 }),
    );
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    await expect(service.analyzeArticle(articleId)).rejects.toThrow(
      'Article full analysis failed: article-1',
    );
    expect(error.mock.calls.flat().join(' ')).not.toContain('SECRET123');
    error.mockRestore();
  });
});
