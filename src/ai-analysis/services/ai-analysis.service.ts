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
import { completionJson } from '../../common/ai/completion.util';
import { getAiModel, getAiReasoningEffort } from '../../common/ai/ai-config';
import {
  ArticleAnalysis,
  ArticleMaterialType,
  ProtectContent,
} from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';
import { safeDisplayHeadline } from '../utils/display-headline.util';
import { isRoutineRelease } from '../utils/is-routine-release.util';

const PRE_ANALYSIS_MAX_COMPLETION_TOKENS = 2048;
const FULL_ANALYSIS_MAX_COMPLETION_TOKENS = 4096;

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
  private model = getAiModel();
  private readonly reasoningEffort = getAiReasoningEffort();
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
      const filePath = path.join(__dirname, '..', 'instructions', 'analyze-article.md');
      this.systemPromptTemplate = readFileSync(filePath, 'utf8');
    } catch (err) {
      this.logger.error('Failed to load analyze-article.md', err);
      this.systemPromptTemplate = '';
    }
  }

  private loadPreAnalysisPrompt(): void {
    try {
      const filePath = path.join(__dirname, '..', 'instructions', 'pre-analyze-article.md');
      this.preAnalysisPromptTemplate = readFileSync(filePath, 'utf8');
    } catch (err) {
      this.logger.error('Failed to load pre-analyze-article.md', err);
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
        // Keep persistence from retaining model Protect output that contains only release metadata
        // or explicit absence of a security issue.
        const persistedProtectContent = normalizeProtectContent(result.protectContent, {
          materialType: result.materialType,
          releaseData: result.releaseData,
          securityData: result.securityData,
          sourceText: [article.title, article.summaryFromFeed, article.rawContent]
            .filter(Boolean)
            .join(' '),
        });
        analysis.protectContent = persistedProtectContent;
        analysis.tags = result.tags;
        analysis.relevanceScore = result.relevanceScore;
        analysis.qualityScore = result.qualityScore;
        analysis.finalScore = Math.round(finalScore * 100) / 100;
        analysis.materialType = result.materialType;
        analysis.urgencyScore = result.urgencyScore;
        analysis.evergreen = result.evergreen;
        analysis.breakingChanges = result.breakingChanges;
        analysis.releaseData = result.releaseData;
        analysis.securityData = result.securityData;
        const routineRelease = isRoutineRelease({
          ...result,
          protectContent: persistedProtectContent,
        });
        analysis.shouldIncludeInDailyDigest = !routineRelease && result.shouldIncludeInDailyDigest;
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

    const startedAt = Date.now();
    try {
      const response = await this.openai.chat.completions.create({
        model: this.model,
        reasoning_effort: this.reasoningEffort,
        messages: [
          { role: 'system', content: this.preAnalysisPromptTemplate },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
        max_completion_tokens: PRE_ANALYSIS_MAX_COMPLETION_TOKENS,
      });
      const parsed = completionJson<Record<string, unknown>>(response, 'Article pre-analysis');
      this.logModelResult('article-pre-analysis', startedAt, response, 'model');

      return {
        isEnglish: parsed.isEnglish === true,
        isPotentiallyRelevant: Boolean(parsed.isPotentiallyRelevant),
        shortReason: String(parsed.shortReason ?? ''),
      };
    } catch (err) {
      this.logModelResult('article-pre-analysis', startedAt, undefined, 'error');
      throw err;
    }
  }

  private async callOpenAI(article: {
    title: string;
    url: string;
    author?: string | null;
    summaryFromFeed?: string | null;
    rawContent?: string | null;
  }): Promise<FullAnalysisResult> {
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

    const startedAt = Date.now();
    let parsed: Record<string, unknown>;
    try {
      const response = await this.openai.chat.completions.create({
        model: this.model,
        reasoning_effort: this.reasoningEffort,
        messages: [
          { role: 'system', content: this.systemPromptTemplate },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
        max_completion_tokens: FULL_ANALYSIS_MAX_COMPLETION_TOKENS,
      });
      parsed = completionJson<Record<string, unknown>>(response, 'Article full analysis');
      this.logModelResult('article-full-analysis', startedAt, response, 'model');
    } catch (err) {
      this.logModelResult('article-full-analysis', startedAt, undefined, 'error');
      throw err;
    }
    const affectedTechnology =
      typeof parsed.affectedTechnology === 'string' ? parsed.affectedTechnology.trim() : null;

    return {
      displayHeadline: safeDisplayHeadline(
        parsed.displayHeadline,
        article.title,
        affectedTechnology,
      ),
      affectedTechnology,
      shortSummary: String(parsed.shortSummary ?? ''),
      longSummary: String(parsed.longSummary ?? parsed.shortSummary ?? ''),
      whyItMatters: String(parsed.whyItMatters ?? ''),
      practicalValue: String(parsed.practicalValue ?? ''),
      protectContent: this.parseProtectContent(parsed.protectContent, article),
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
      relevanceScore: clampScore(parsed.relevanceScore),
      qualityScore: clampScore(parsed.qualityScore),
      materialType: isValidMaterialType(parsed.materialType)
        ? parsed.materialType
        : ArticleMaterialType.ARTICLE,
      urgencyScore: clampScore(parsed.urgencyScore),
      evergreen: Boolean(parsed.evergreen),
      breakingChanges: Boolean(parsed.breakingChanges),
      releaseData:
        parsed.releaseData && typeof parsed.releaseData === 'object'
          ? (parsed.releaseData as Record<string, unknown>)
          : null,
      securityData:
        parsed.securityData && typeof parsed.securityData === 'object'
          ? (parsed.securityData as Record<string, unknown>)
          : null,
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

  private logModelResult(
    operation: string,
    startedAt: number,
    response:
      | { model?: unknown; usage?: unknown; choices?: Array<{ finish_reason?: unknown }> }
      | undefined,
    outcome: 'model' | 'error',
  ): void {
    this.logger.info('OpenAI analysis completion', {
      operation,
      outcome,
      model: response?.model ?? this.model,
      finishReason: response?.choices?.[0]?.finish_reason ?? null,
      latencyMs: Date.now() - startedAt,
      usage: response?.usage ?? null,
    });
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
    return {
      summary,
      evidence: groundedEvidence.slice(0, 3),
      actions: actions.slice(0, 3),
    };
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

function isValidMaterialType(value: unknown): value is ArticleMaterialType {
  return (Object.values(ArticleMaterialType) as unknown[]).includes(value);
}

function normalizeProtectContent(
  value: ProtectContent | null,
  context: Pick<FullAnalysisResult, 'materialType' | 'releaseData' | 'securityData'> & {
    sourceText: string;
  },
): ProtectContent | null {
  if (!value) return null;

  const cves = Array.isArray(context.securityData?.cve)
    ? context.securityData.cve.filter(
        (item): item is string => typeof item === 'string' && Boolean(item.trim()),
      )
    : [];
  const severityValue = context.securityData?.severity;
  const severity = typeof severityValue === 'string' ? normalizeText(severityValue) : '';
  const sourceText = normalizeText(context.sourceText);
  const fixedVersion =
    typeof context.releaseData?.version === 'string' ? context.releaseData.version.trim() : '';
  const hasSecurityFixMarker =
    /\bsecurity\s+(?:release|fix(?:es)?|patch(?:es)?)\b/i.test(sourceText) ||
    /\bupdate\s+urgency\s*security\b/i.test(sourceText);
  const isConfirmedSecurityRelease =
    (context.materialType === ArticleMaterialType.RELEASE_NOTES || context.releaseData != null) &&
    Boolean(fixedVersion) &&
    sourceText.includes(normalizeText(fixedVersion)) &&
    /\b(?:high|medium)\b/i.test(severity) &&
    hasSecurityFixMarker &&
    (cves.length === 0 || /\bcve\s*\d{4}\s*\d+\b/i.test(sourceText));

  const positiveEvidence = value.evidence.filter((evidence) => {
    const text = normalizeText(evidence);
    const hasConcreteChange =
      /\b(?:security\s+(?:fix(?:es)?|patch(?:es)?|issues?|flaws?)|migration\s+required|compatib\w*|breaking\s+change|boot\s+failure|startup\s+failure|fails?\s+to\s+boot|cannot\s+start|authenticat\w+\s+required|crash\w*|outage\w*|downtime|regression\w*|incident\w*|data\s+loss|remote\s+code\s+execution|production\s+(?:reliab\w*|failure|repair|issue)|replica\s+set.*containers?\s+running|reconnect\w*\s+isolated\s+networks?)\b/i.test(
        text,
      );
    const hasExplicitInjectionFix =
      /\b(?:fix\w*|prevent\w*|mitigat\w*|patch\w*|block\w*|sanitiz\w*)\b.{0,80}\b(?:css\s+property|property|script|command|sql)\s+injection\b/i.test(
        text,
      );
    const hasPositiveIssue =
      /\b(?:cve|vulnerabilit\w*|exploit\w*)\b/i.test(text) ||
      hasConcreteChange ||
      hasExplicitInjectionFix ||
      (isConfirmedSecurityRelease && hasLocalSeverityCveContext(text, sourceText));
    const isExplicitAbsence = /\bno\b.*\b(?:advisory|vulnerabilit(?:y|ies))\b/i.test(text);

    // Boilerplate may share an excerpt with a real fix; reject only metadata-only evidence.
    return hasPositiveIssue && (!isExplicitAbsence || hasConcreteChange);
  });

  if (positiveEvidence.length === 0) return null;

  const groundedActions = value.actions.filter((action) => {
    const normalizedAction = normalizeText(action);
    if (sourceText.includes(normalizedAction)) return true;
    return isConfirmedSecurityRelease && isNarrowSecurityReleaseAction(action, fixedVersion);
  });

  return { ...value, evidence: positiveEvidence, actions: groundedActions.slice(0, 3) };
}

function isNarrowSecurityReleaseAction(action: string, fixedVersion: string): boolean {
  const normalized = normalizeText(action);
  if (!normalized || !fixedVersion) return false;
  if (
    /\b(?:older than|before|or later|and newer|at least|latest|rotate|monitor|disable|restrict|scan|rollback)\b/i.test(
      normalized,
    )
  ) {
    return false;
  }
  const checksDeployedVersion =
    /\bcheck\b.*\bdeployed\b.*\b(?:version|major(?: line)?)\b.*\b(?:advisory|official(?:\s+[a-z0-9._-]+){0,3}\s+release)\b/i.test(
      normalized,
    );
  const plansExactUpgrade =
    normalized.includes(normalizeText(fixedVersion)) &&
    /\bplan\b.*\bupgrade\b.*\b(?:exactly\s+)?(?:to\s+)?[a-z0-9._-]+\b/i.test(normalized);
  return checksDeployedVersion || plansExactUpgrade;
}

function hasLocalSeverityCveContext(evidence: string, source: string): boolean {
  if (!/\b(?:high|medium)\b/i.test(evidence)) return false;
  const meaningfulWords = evidence
    .split(' ')
    .filter(
      (word) => word.length > 2 && !new Set(['the', 'and', 'for', 'with', 'during']).has(word),
    );
  if (meaningfulWords.length < 5) return false;

  const sourceTokens = source.split(' ');
  const evidenceTokens = evidence.split(' ');
  for (let index = 0; index <= sourceTokens.length - evidenceTokens.length; index++) {
    if (!evidenceTokens.every((token, offset) => sourceTokens[index + offset] === token)) {
      continue;
    }
    const preceding = sourceTokens.slice(Math.max(0, index - 12), index).join(' ');
    if (/\bcve\s*\d{4}\s*\d+\b/i.test(preceding)) return true;
  }
  return false;
}
