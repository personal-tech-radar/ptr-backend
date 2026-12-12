import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import * as path from 'path';
import { DataSource, Repository } from 'typeorm';
import { LoggingService } from '../../common/logging/logging.service';
import { ArticlesService } from '../../articles/services/articles.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { getArticleSkipReason } from '../../articles/article-date-policy';
import { TechnologyInterestResolverService } from '../../taxonomy/services/technology-interest-resolver.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  ArticleAnalysis,
  ArticleComplexityLevel,
  ArticleMaterialType,
  ProtectContent,
} from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';
import { safeDisplayHeadline } from '../utils/display-headline.util';

interface PreAnalysisResult {
  isEnglish: boolean;
  isPotentiallyRelevant: boolean;
  shortReason: string;
}

interface FullAnalysisResult {
  displayHeadline: string;
  affectedTechnology: string | null;
  shortSummary: string;
  longSummary: string;
  whyItMatters: string;
  practicalValue: string;
  protectContent: ProtectContent | null;
  tags: string[];
  relevanceScore: number;
  qualityScore: number;
  complexityLevel: ArticleComplexityLevel;
  materialType: ArticleMaterialType;
  urgencyScore: number;
  evergreen: boolean;
  breakingChanges: boolean;
  releaseData: Record<string, unknown> | null;
  securityData: Record<string, unknown> | null;
  technologySignals: string[];
  interestSignals: string[];
  shouldIncludeInDailyDigest: boolean;
  shouldIncludeInWeeklyDigest: boolean;
}

// Two-stage, fully global pipeline (no per-user dimension — see the removed ArticleRelevance
// entity/MVP3 phase 3 spec). Stage 1 (pre-screen) always creates the ArticleAnalysis row; Stage 2
// (full analysis) fills it in in place and stamps `fullAnalysisAt`, which is the single source of
// truth for "has Stage 2 run".
@Injectable()
export class AiAnalysisService implements OnModuleInit {
  private readonly logger = new LoggingService(AiAnalysisService.name);
  private openai: OpenAI;
  private systemPromptTemplate: string = '';
  private preAnalysisPromptTemplate: string = '';

  constructor(
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    private readonly articlesService: ArticlesService,
    private readonly technologyInterestResolverService: TechnologyInterestResolverService,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly metricsService: MetricsService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.loadSystemPrompt();
    this.loadPreAnalysisPrompt();
  }

  private loadSystemPrompt(): void {
    try {
      const filePath = path.join(__dirname, '..', 'instructions', 'analyze-article.txt');
      this.systemPromptTemplate = readFileSync(filePath, 'utf8');
    } catch (err) {
      this.logger.error('Failed to load analyze-article.txt', err);
      this.systemPromptTemplate = '';
    }
  }

  private loadPreAnalysisPrompt(): void {
    try {
      const filePath = path.join(__dirname, '..', 'instructions', 'pre-analyze-article.txt');
      this.preAnalysisPromptTemplate = readFileSync(filePath, 'utf8');
    } catch (err) {
      this.logger.error('Failed to load pre-analyze-article.txt', err);
      this.preAnalysisPromptTemplate = '';
    }
  }

  async analyzeArticle(articleId: string): Promise<void> {
    const article = await this.articlesService.findOne(articleId);

    const skipReason = getArticleSkipReason(article.publishedAt);
    if (skipReason) {
      this.logger.info('Article outside analysis window, skipping', {
        articleId,
        publishedAt: article.publishedAt,
      });
      await this.articlesService.updateStatus(articleId, ArticleStatus.SKIPPED, skipReason);
      return;
    }

    const existing = await this.analysisRepo.findOne({ where: { articleId } });

    if (existing) {
      if (existing.invalidatedAt) {
        const preResult = await this.callOpenAIPreAnalysis(
          article.title,
          article.summaryFromFeed,
          undefined,
          article.rawContent,
        );
        const isRelevant = preResult.isEnglish && preResult.isPotentiallyRelevant;
        if (!isRelevant) {
          await this.articlesService.updateStatus(articleId, ArticleStatus.SKIPPED);
          return;
        }
        const completed = await this.runFullAnalysis(article, existing);
        if (!completed) return;
        existing.preScreenIsRelevant = true;
        existing.preScreenReason = preResult.shortReason;
        existing.preScreenAt = new Date();
        await this.analysisRepo.save(existing);
        return;
      }
      if (existing.preScreenIsRelevant === false) {
        await this.articlesService.updateStatus(articleId, ArticleStatus.SKIPPED);
        return;
      }
      if (existing.fullAnalysisAt) {
        await this.articlesService.updateStatus(articleId, ArticleStatus.ANALYZED);
        return;
      }
      // preScreenIsRelevant=true but fullAnalysisAt not set — idempotent resume into Stage 2.
      await this.runFullAnalysis(article, existing);
      return;
    }

    try {
      const preResult = await this.callOpenAIPreAnalysis(
        article.title,
        article.summaryFromFeed,
        undefined,
        article.rawContent,
      );

      const analysis = await this.analysisRepo.save(
        this.analysisRepo.create({
          articleId,
          preScreenIsRelevant: preResult.isEnglish && preResult.isPotentiallyRelevant,
          preScreenReason: preResult.isEnglish ? preResult.shortReason : 'non_english',
          preScreenAt: new Date(),
        }),
      );

      this.logger.info('Pre-screen complete', {
        articleId,
        relevant: preResult.isEnglish && preResult.isPotentiallyRelevant,
        reason: preResult.shortReason,
      });

      if (!preResult.isEnglish || !preResult.isPotentiallyRelevant) {
        await this.articlesService.updateStatus(articleId, ArticleStatus.SKIPPED);
        await this.metricsService.increment('pre_analysis_total', { outcome: 'skipped' });
        return;
      }

      await this.metricsService.increment('pre_analysis_total', { outcome: 'accepted' });

      await this.runFullAnalysis(article, analysis);
    } catch (err) {
      if (err?.code === '23505') {
        this.logger.warn('ArticleAnalysis already exists, resuming from existing record', {
          articleId,
        });
        const existingAnalysis = await this.analysisRepo.findOne({ where: { articleId } });
        if (existingAnalysis?.preScreenIsRelevant && !existingAnalysis.fullAnalysisAt) {
          await this.runFullAnalysis(article, existingAnalysis);
        } else {
          await this.articlesService.updateStatus(articleId, ArticleStatus.ANALYZED);
        }
        return;
      }
      this.logger.error('Pre-screen failed', err, {
        articleId,
        ...this.providerErrorMeta(err, 'pre-analysis'),
      });
      await this.articlesService.updateStatus(articleId, ArticleStatus.FAILED);
      await this.metricsService.increment('pre_analysis_total', { outcome: 'failed' });
    }
  }

  // Pre-screen stage only, deliberately isolated from `analyzeArticle`'s chain into full
  // analysis. Used by SourceCandidatesService to sample a bounded set of candidate articles
  // during promotion without spending full-analysis tokens on URLs that may never become a
  // real source. Idempotent: returns the existing analysis row if one is already there.
  async preAnalyzeArticle(
    articleId: string,
    requiredTaxonomyName?: string,
  ): Promise<ArticleAnalysis> {
    const existing = await this.analysisRepo.findOne({ where: { articleId } });
    if (existing) return existing;

    const article = await this.articlesService.findOne(articleId);
    const preResult = await this.callOpenAIPreAnalysis(
      article.title,
      article.summaryFromFeed,
      requiredTaxonomyName,
      article.rawContent,
    );

    try {
      const saved = await this.analysisRepo.save(
        this.analysisRepo.create({
          articleId,
          preScreenIsRelevant: preResult.isEnglish && preResult.isPotentiallyRelevant,
          preScreenReason: preResult.isEnglish ? preResult.shortReason : 'non_english',
          preScreenAt: new Date(),
        }),
      );
      this.logger.info('Pre-screen-only complete (candidate sampling)', {
        articleId,
        relevant: preResult.isEnglish && preResult.isPotentiallyRelevant,
      });
      return saved;
    } catch (err) {
      if (err?.code === '23505') {
        const raced = await this.analysisRepo.findOne({ where: { articleId } });
        if (raced) return raced;
      }
      throw err;
    }
  }

  private async runFullAnalysis(
    article: {
      id: string;
      title: string;
      url: string;
      author?: string | null;
      summaryFromFeed?: string | null;
      rawContent?: string | null;
    },
    analysis: ArticleAnalysis,
  ): Promise<boolean> {
    const articleId = article.id;

    try {
      const result = await this.callOpenAI(article);
      const finalScore = Number(result.relevanceScore) * 0.6 + Number(result.qualityScore) * 0.4;

      const resolved = await this.resolveSignalLinks(
        result.technologySignals,
        result.interestSignals,
      );
      const affectedTechnology = result.affectedTechnology
        ? await this.technologyInterestResolverService.resolveExistingExact(
            TechnologyInterestKind.TECHNOLOGY,
            result.affectedTechnology,
          )
        : null;
      const canonicalAffectedTechnology =
        affectedTechnology && resolved.technologyIds.includes(affectedTechnology.id)
          ? affectedTechnology.name
          : null;
      await this.dataSource.transaction(async (manager) => {
        // Mutate the already-fetched entity and save() it, rather than manager.update() with a
        // partial — TypeORM's QueryDeepPartialEntity typing for update() doesn't accept the
        // jsonb Record<string, unknown> shape of releaseData/securityData cleanly.
        analysis.shortSummary = result.shortSummary;
        analysis.displayHeadline = result.displayHeadline;
        // The portal receives a canonical taxonomy name, never an untrusted model synonym.
        analysis.affectedTechnology = canonicalAffectedTechnology;
        analysis.longSummary = result.longSummary;
        analysis.whyItMatters = result.whyItMatters;
        analysis.practicalValue = result.practicalValue;
        analysis.protectContent = result.protectContent;
        analysis.tags = result.tags;
        analysis.relevanceScore = result.relevanceScore;
        analysis.qualityScore = result.qualityScore;
        analysis.finalScore = Math.round(finalScore * 100) / 100;
        analysis.complexityLevel = result.complexityLevel;
        analysis.materialType = result.materialType;
        analysis.urgencyScore = result.urgencyScore;
        analysis.evergreen = result.evergreen;
        analysis.breakingChanges = result.breakingChanges;
        analysis.releaseData = result.releaseData;
        analysis.securityData = result.securityData;
        const routineRelease = isRoutineRelease(result);
        analysis.shouldIncludeInDailyDigest =
          !routineRelease && result.shouldIncludeInDailyDigest;
        analysis.shouldIncludeInWeeklyDigest =
          !routineRelease && result.shouldIncludeInWeeklyDigest;
        analysis.fullAnalysisAt = new Date();
        analysis.invalidatedAt = null;

        await manager.save(ArticleAnalysis, analysis);
        // Replace the taxonomy snapshot only after signal resolution succeeds. Keeping this
        // delete in the same transaction prevents stale links from surviving re-analysis while
        // preserving the previous snapshot if any write fails.
        await manager.delete(ArticleTechnologyInterest, { articleId });

        for (const technologyInterestId of resolved.ids) {
          await manager.save(
            ArticleTechnologyInterest,
            manager.create(ArticleTechnologyInterest, { articleId, technologyInterestId }),
          );
        }
      });

      await this.articlesService.updateStatus(articleId, ArticleStatus.ANALYZED);
      await this.metricsService.increment('full_analysis_total', { outcome: 'completed' });

      this.logger.info('Full analysis complete', {
        articleId,
        relevance: result.relevanceScore,
        quality: result.qualityScore,
        include: result.shouldIncludeInDailyDigest,
      });
      return true;
    } catch (err) {
      this.logger.error('Full analysis failed', err, {
        articleId,
        ...this.providerErrorMeta(err, 'full-analysis'),
      });
      await this.articlesService.updateStatus(articleId, ArticleStatus.FAILED);
      return false;
    }
  }

  private providerErrorMeta(
    error: unknown,
    requestContext: 'pre-analysis' | 'full-analysis',
  ): {
    provider: 'openai';
    providerStatus: number | null;
    retryable: boolean;
    requestContext: string;
  } {
    const status =
      typeof error === 'object' && error !== null && 'status' in error
        ? (error as { status?: unknown }).status
        : null;
    const providerStatus = typeof status === 'number' ? status : null;

    return {
      provider: 'openai',
      providerStatus,
      retryable: providerStatus === null || providerStatus === 429 || providerStatus >= 500,
      requestContext,
    };
  }

  // Resolves each technologySignals/interestSignals entry against the existing taxonomy catalog
  // only (exact canonical name or explicit alias; never resolve()/create or fuzzy similarity).
  // Unmatched signals are dropped silently: an article's analysis output must never grow or
  // ambiguously remap the taxonomy.
  private async resolveSignalLinks(
    technologySignals: string[],
    interestSignals: string[],
  ): Promise<{ ids: string[]; technologyIds: string[]; technologyNames: string[] }> {
    const resolvedIds: string[] = [];
    const technologyIds: string[] = [];
    const technologyNames: string[] = [];

    for (const rawName of technologySignals) {
      const match = await this.technologyInterestResolverService.resolveExistingExact(
        TechnologyInterestKind.TECHNOLOGY,
        rawName,
      );
      if (match) {
        resolvedIds.push(match.id);
        technologyIds.push(match.id);
        technologyNames.push(match.name);
      }
    }

    for (const rawName of interestSignals) {
      const match = await this.technologyInterestResolverService.resolveExistingExact(
        TechnologyInterestKind.INTEREST,
        rawName,
      );
      if (match) resolvedIds.push(match.id);
    }

    return {
      ids: Array.from(new Set(resolvedIds)),
      technologyIds: Array.from(new Set(technologyIds)),
      technologyNames: Array.from(new Set(technologyNames)),
    };
  }

  private async callOpenAIPreAnalysis(
    title: string,
    summaryFromFeed: string | null,
    requiredTaxonomyName?: string,
    rawContent?: string | null,
  ): Promise<PreAnalysisResult> {
    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

    const taxonomy = await this.technologyInterestQueryService.findAllActive();

    const userContent = [
      `Title: ${title}`,
      summaryFromFeed ? `Description: ${summaryFromFeed.slice(0, 500)}` : null,
      rawContent
        ? `Article content excerpt:\n${rawContent.replace(/<[^>]+>/g, ' ').slice(0, 6000)}`
        : null,
      requiredTaxonomyName
        ? `Required technology or interest: ${requiredTaxonomyName}`
        : `Technologies: ${taxonomy
            .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
            .map((item) => item.name)
            .join(', ')}`,
      requiredTaxonomyName
        ? null
        : `Interests: ${taxonomy
            .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
            .map((item) => item.name)
            .join(', ')}`,
    ]
      .filter(Boolean)
      .join('\n');

    const response = await this.openai.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: this.preAnalysisPromptTemplate },
        { role: 'user', content: userContent },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
    });

    const raw = response.choices[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(raw);

    return {
      isEnglish: parsed.isEnglish === true,
      isPotentiallyRelevant: Boolean(parsed.isPotentiallyRelevant),
      shortReason: String(parsed.shortReason ?? ''),
    };
  }

  private async callOpenAI(article: {
    title: string;
    url: string;
    author?: string | null;
    summaryFromFeed?: string | null;
    rawContent?: string | null;
  }): Promise<FullAnalysisResult> {
    const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
    const taxonomy = await this.technologyInterestQueryService.findAllActive();
    const taxonomyCatalog = taxonomy
      .map(
        (item) =>
          `${item.kind}: ${item.name}${item.aliases.length ? ` (aliases: ${item.aliases.join(', ')})` : ''}`,
      )
      .join('\n');

    const userContent = [
      `Title: ${article.title}`,
      `URL: ${article.url}`,
      article.author ? `Author: ${article.author}` : null,
      article.summaryFromFeed ? `Summary: ${article.summaryFromFeed.slice(0, 1000)}` : null,
      article.rawContent ? `Article content excerpt:\n${article.rawContent.slice(0, 12000)}` : null,
      `Available taxonomy (signals must use these canonical names or aliases):\n${taxonomyCatalog}`,
    ]
      .filter(Boolean)
      .join('\n');

    const response = await this.openai.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: this.systemPromptTemplate },
        { role: 'user', content: userContent },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.3,
    });

    const raw = response.choices[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(raw);
    const affectedTechnology =
      typeof parsed.affectedTechnology === 'string' ? parsed.affectedTechnology.trim() : null;

    return {
      displayHeadline: safeDisplayHeadline(parsed.displayHeadline, article.title, affectedTechnology),
      affectedTechnology,
      shortSummary: String(parsed.shortSummary ?? ''),
      longSummary: String(parsed.longSummary ?? parsed.shortSummary ?? ''),
      whyItMatters: String(parsed.whyItMatters ?? ''),
      practicalValue: String(parsed.practicalValue ?? ''),
      protectContent: this.parseProtectContent(parsed.protectContent, article),
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
      relevanceScore: clampScore(parsed.relevanceScore),
      qualityScore: clampScore(parsed.qualityScore),
      complexityLevel: isValidComplexityLevel(parsed.complexityLevel)
        ? parsed.complexityLevel
        : ArticleComplexityLevel.INTERMEDIATE,
      materialType: isValidMaterialType(parsed.materialType)
        ? parsed.materialType
        : ArticleMaterialType.ARTICLE,
      urgencyScore: clampScore(parsed.urgencyScore),
      evergreen: Boolean(parsed.evergreen),
      breakingChanges: Boolean(parsed.breakingChanges),
      releaseData:
        parsed.releaseData && typeof parsed.releaseData === 'object' ? parsed.releaseData : null,
      securityData:
        parsed.securityData && typeof parsed.securityData === 'object' ? parsed.securityData : null,
      technologySignals: Array.isArray(parsed.technologySignals)
        ? parsed.technologySignals.map(String)
        : [],
      interestSignals: Array.isArray(parsed.interestSignals)
        ? parsed.interestSignals.map(String)
        : [],
      shouldIncludeInDailyDigest: Boolean(parsed.shouldIncludeInDailyDigest),
      shouldIncludeInWeeklyDigest: Boolean(parsed.shouldIncludeInWeeklyDigest),
    };
  }

  private parseProtectContent(
    value: unknown,
    article: { title: string; summaryFromFeed?: string | null; rawContent?: string | null },
  ): ProtectContent | null {
    if (!value || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    const summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
    const evidence = Array.isArray(raw.evidence)
      ? raw.evidence
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const actions = Array.isArray(raw.actions)
      ? raw.actions
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const corpus = normalizeText(
      [article.title, article.summaryFromFeed, article.rawContent].filter(Boolean).join(' '),
    );
    const groundedEvidence = evidence.filter((item) => corpus.includes(normalizeText(item)));
    // Guidance is intentionally discarded unless the model supplied source-grounded evidence.
    // This prevents a generic specialist article from acquiring invented remediation steps.
    if (!summary || groundedEvidence.length === 0) return null;
    const groundedActions = actions.filter((action) => {
      const normalizedAction = normalizeText(action);
      return normalizedAction.length > 0 && corpus.includes(normalizedAction);
    });
    const groundedSummary = this.groundProtectSummary(
      summary,
      groundedEvidence,
      corpus,
      groundedActions,
    );
    return {
      summary: groundedSummary,
      evidence: groundedEvidence.slice(0, 3),
      actions: groundedActions.slice(0, 5),
    };
  }

  private groundProtectSummary(
    summary: string,
    evidence: string[],
    corpus: string,
    actions: string[],
  ): string {
    const normalizedSummary = normalizeText(summary);
    const normalizedCorpus = normalizeText(corpus);
    const evidenceTerms = new Set(evidence.flatMap((item) => normalizeText(item).split(' ')));
    const summaryTerms = normalizeText(summary).split(' ').filter(Boolean);
    const groundedTermCount = summaryTerms.filter((term) => evidenceTerms.has(term)).length;
    const containsGroundedEvidence =
      groundedTermCount >= Math.min(3, Math.max(1, evidenceTerms.size));
    const actionWords =
      /\b(upgrade|update|patch|rotate|enable|disable|configure|install|migrat|review|remove|apply|use|avoid|should|must|need to)\b/;
    const actionIsGrounded =
      !actionWords.test(normalizedSummary) ||
      actions.some((action) => normalizedSummary.includes(normalizeText(action))) ||
      normalizedCorpus.includes(normalizedSummary);
    if (containsGroundedEvidence && actionIsGrounded) return summary;
    return `Source evidence: ${evidence.join(' ')}`;
  }
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/<[^>]*>/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function clampScore(value: unknown): number {
  return Math.min(100, Math.max(0, Number(value ?? 0)));
}

function isValidComplexityLevel(value: unknown): value is ArticleComplexityLevel {
  return (Object.values(ArticleComplexityLevel) as unknown[]).includes(value);
}

function isValidMaterialType(value: unknown): value is ArticleMaterialType {
  return (Object.values(ArticleMaterialType) as unknown[]).includes(value);
}

function isRoutineRelease(result: FullAnalysisResult): boolean {
  const isRelease = result.materialType === ArticleMaterialType.RELEASE_NOTES || result.releaseData;
  return Boolean(
    isRelease &&
      !result.breakingChanges &&
      result.securityData == null &&
      !result.protectContent?.evidence?.length &&
      !result.protectContent?.actions?.length,
  );
}
