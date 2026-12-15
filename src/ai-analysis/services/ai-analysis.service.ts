import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import { ChatCompletion } from 'openai/resources/chat/completions';
import * as path from 'path';
import { DataSource, Repository } from 'typeorm';
import { ArticlesService } from '../../articles/services/articles.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { getArticleSkipReason } from '../../articles/article-date-policy';
import { TechnologyInterestResolverService } from '../../taxonomy/services/technology-interest-resolver.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import { completionJson } from '../../common/ai/completion.util';
import { getAiModel, getAiReasoningEffort } from '../../common/ai/ai-config';
import { LoggingService } from '../../common/logging/logging.service';
import { UnrecoverableError } from 'bullmq';
import {
  ArticleAnalysis,
  ArticleMaterialType,
  ContentClassification,
  ProtectContent,
} from '../entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../entities/article-technology-interest.entity';

interface FullAnalysisResult {
  isEnglish: boolean;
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
  breakingChanges: boolean;
  releaseData: Record<string, unknown> | null;
  securityData: Record<string, unknown> | null;
  technologySignals: string[];
  interestSignals: string[];
  contentClassification: ContentClassification;
}

@Injectable()
export class AiAnalysisService implements OnModuleInit {
  private readonly logger = new LoggingService(AiAnalysisService.name);
  private model = getAiModel();
  private readonly reasoningEffort = getAiReasoningEffort();
  private openai: OpenAI;
  private systemPrompt = '';

  constructor(
    @InjectRepository(ArticleAnalysis) private readonly analysisRepo: Repository<ArticleAnalysis>,
    private readonly articlesService: ArticlesService,
    private readonly technologyInterestResolverService: TechnologyInterestResolverService,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly metricsService: MetricsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      maxRetries: 0,
      timeout: 60_000,
    });
    const filePath = path.join(__dirname, '..', 'instructions', 'analyze-article.md');
    this.systemPrompt = readFileSync(filePath, 'utf8');
    if (!this.systemPrompt.trim())
      throw new Error('Required AI prompt is missing or empty: analyze-article.md');
  }

  async analyzeArticle(articleId: string): Promise<void> {
    const article = await this.articlesService.findOne(articleId);
    const skipReason = getArticleSkipReason(article.publishedAt);
    if (skipReason) {
      await this.articlesService.updateStatus(articleId, ArticleStatus.SKIPPED, skipReason);
      return;
    }
    let analysis = await this.analysisRepo.findOne({ where: { articleId } });
    if (analysis?.fullAnalysisAt && !analysis.invalidatedAt) {
      const status =
        analysis.contentClassification === ContentClassification.REJECTED ||
        analysis.isEnglish === false
          ? ArticleStatus.REJECTED
          : ArticleStatus.ANALYZED;
      await this.articlesService.updateStatus(articleId, status);
      return;
    }
    if (!analysis) analysis = this.analysisRepo.create({ articleId });
    const fullText = article.rawContent?.trim()
      ? article.rawContent
      : article.summaryFromFeed?.trim()
        ? article.summaryFromFeed
        : '';
    if (!fullText) {
      await this.articlesService.updateStatus(articleId, ArticleStatus.FAILED);
      throw new UnrecoverableError(`Article analysis has no content: ${articleId}`);
    }
    try {
      const result = await this.callOpenAI(article);
      const resolved = await this.resolveSignalLinks(
        result.technologySignals,
        result.interestSignals,
      );
      const affected = result.affectedTechnology
        ? await this.technologyInterestResolverService.resolveExistingExact(
            TechnologyInterestKind.TECHNOLOGY,
            result.affectedTechnology,
          )
        : null;
      const canonicalAffected =
        affected && resolved.technologyIds.includes(affected.id) ? affected.name : null;
      await this.dataSource.transaction(async (manager) => {
        Object.assign(analysis, {
          isEnglish: result.isEnglish,
          displayHeadline: result.displayHeadline,
          affectedTechnology: canonicalAffected,
          shortSummary: result.shortSummary,
          longSummary: result.longSummary,
          whyItMatters: result.whyItMatters,
          practicalValue: result.practicalValue,
          protectContent: result.protectContent,
          tags: result.tags,
          relevanceScore: result.relevanceScore,
          qualityScore: result.qualityScore,
          finalScore:
            Math.round((result.relevanceScore * 0.6 + result.qualityScore * 0.4) * 100) / 100,
          materialType: result.materialType,
          urgencyScore: result.urgencyScore,
          breakingChanges: result.breakingChanges,
          contentClassification: result.contentClassification,
          releaseData: result.releaseData,
          securityData: result.securityData,
          fullAnalysisAt: new Date(),
          invalidatedAt: null,
        });
        await manager.save(ArticleAnalysis, analysis);
        await manager.delete(ArticleTechnologyInterest, { articleId });
        for (const technologyInterestId of resolved.ids)
          await manager.save(
            ArticleTechnologyInterest,
            manager.create(ArticleTechnologyInterest, { articleId, technologyInterestId }),
          );
      });
      await this.articlesService.updateStatus(
        articleId,
        !result.isEnglish || result.contentClassification === ContentClassification.REJECTED
          ? ArticleStatus.REJECTED
          : ArticleStatus.ANALYZED,
      );
      await this.metricsService.increment('full_analysis_total', {
        outcome:
          !result.isEnglish || result.contentClassification === ContentClassification.REJECTED
            ? 'rejected'
            : 'completed',
      });
    } catch (err) {
      this.logger.error('Full article analysis failed', err, { articleId });
      await this.articlesService.updateStatus(articleId, ArticleStatus.FAILED);
      throw new UnrecoverableError(`Article full analysis failed: ${articleId}`);
    }
  }

  private logProviderResult(
    articleId: string,
    startedAt: number,
    response: ChatCompletion | undefined,
    outcome: 'model' | 'error',
    attempt: number,
    contentTruncated: boolean,
    error?: unknown,
  ): void {
    this.logger.info('OpenAI analysis completion', {
      operation: 'article-enrichment',
      articleId,
      outcome,
      model: response?.model ?? this.model,
      usage: response?.usage ?? null,
      attempt,
      contentTruncated,
      latencyMs: Date.now() - startedAt,
      ...(error ? this.providerErrorMeta(error) : {}),
    });
  }

  private providerErrorMeta(error: unknown): {
    providerStatus: number | null;
    providerCode: string | null;
    requestId: string | null;
  } {
    const value = error as {
      status?: unknown;
      code?: unknown;
      request_id?: unknown;
      requestId?: unknown;
    };
    return {
      providerStatus: typeof value.status === 'number' ? value.status : null,
      providerCode: typeof value.code === 'string' ? value.code : null,
      requestId:
        typeof value.request_id === 'string'
          ? value.request_id.slice(0, 128)
          : typeof value.requestId === 'string'
            ? value.requestId.slice(0, 128)
            : null,
    };
  }

  private async resolveSignalLinks(technologies: string[], interests: string[]) {
    const ids: string[] = [],
      technologyIds: string[] = [];
    for (const name of technologies) {
      const match = await this.technologyInterestResolverService.resolveExistingExact(
        TechnologyInterestKind.TECHNOLOGY,
        name,
      );
      if (match) {
        ids.push(match.id);
        technologyIds.push(match.id);
      }
    }
    for (const name of interests) {
      const match = await this.technologyInterestResolverService.resolveExistingExact(
        TechnologyInterestKind.INTEREST,
        name,
      );
      if (match) ids.push(match.id);
    }
    return { ids: [...new Set(ids)], technologyIds: [...new Set(technologyIds)] };
  }

  private async callOpenAI(article: {
    id: string;
    title: string;
    url: string;
    author?: string | null;
    summaryFromFeed?: string | null;
    rawContent?: string | null;
    publishedAt?: Date | null;
    source?: { role?: string | null; eligibleDirections?: string[] | null };
  }): Promise<FullAnalysisResult> {
    const taxonomy = await this.technologyInterestQueryService.findAllActive();
    const taxonomyInput = {
      technologies: taxonomy
        .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((item) => ({ name: item.name, aliases: item.aliases })),
      interests: taxonomy
        .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
        .map((item) => ({ name: item.name, aliases: item.aliases })),
    };
    const requestInput = (text: string, contentTruncated: boolean) =>
      JSON.stringify({
        article: {
          title: article.title,
          text,
          url: article.url,
          publishedAt: article.publishedAt?.toISOString?.() ?? null,
        },
        taxonomy: taxonomyInput,
        contentTruncated,
      });
    const request = (userContent: string) => ({
      model: this.model,
      reasoning_effort: this.reasoningEffort,
      messages: [
        { role: 'system' as const, content: this.systemPrompt },
        { role: 'user' as const, content: userContent },
      ],
      response_format: { type: 'json_object' as const },
      max_completion_tokens: 8192,
    });
    const fullText = article.rawContent?.trim()
      ? article.rawContent
      : article.summaryFromFeed?.trim()
        ? article.summaryFromFeed
        : '';
    const initialInput = requestInput(fullText, false);
    let response: ChatCompletion;
    let usedFallback = false;
    const initialStartedAt = Date.now();
    try {
      response = (await this.openai.chat.completions.create(
        request(initialInput),
      )) as ChatCompletion;
    } catch (err) {
      this.logProviderResult(article.id, initialStartedAt, undefined, 'error', 1, false, err);
      if (!isContextLengthError(err) || !article.rawContent) throw err;
      const prefix = fittingPrefix(fullText, requestInput, this.systemPrompt, this.model, err);
      if (!prefix)
        throw new Error('Article context exceeded provider limit and no bounded prefix fits');
      const fallbackStartedAt = Date.now();
      usedFallback = true;
      try {
        response = (await this.openai.chat.completions.create(
          request(requestInput(prefix, true)),
        )) as ChatCompletion;
      } catch (fallbackError) {
        this.logProviderResult(
          article.id,
          fallbackStartedAt,
          undefined,
          'error',
          2,
          true,
          fallbackError,
        );
        throw fallbackError;
      }
      this.logProviderResult(article.id, fallbackStartedAt, response, 'model', 2, true);
    }
    if (!response!) {
      throw new Error('Article analysis provider returned no response');
    }
    if (!usedFallback && response.choices?.[0]) {
      this.logProviderResult(article.id, initialStartedAt, response, 'model', 1, false);
    }
    const result = validateFullAnalysis(
      completionJson<Record<string, unknown>>(response, 'Article analysis'),
      taxonomy,
      article,
    );
    if (
      (result.contentClassification === ContentClassification.PROTECT ||
        result.contentClassification === ContentClassification.BOTH) &&
      !result.protectContent?.evidence.length
    )
      throw new Error('Protect analysis response is missing an evidence explanation');
    return result;
  }
}
function isContextLengthError(err: unknown): boolean {
  const x = err as { code?: unknown; error?: { code?: unknown }; message?: unknown };
  return (
    x?.code === 'context_length_exceeded' ||
    x?.error?.code === 'context_length_exceeded' ||
    (typeof x?.message === 'string' &&
      /context_length_exceeded|maximum context length/i.test(x.message))
  );
}
function fittingPrefix(
  raw: string,
  buildInput: (text: string, contentTruncated: boolean) => string,
  system: string,
  model: string,
  error: unknown,
): string | null {
  // This path is reached only after the provider rejected the complete request for context size.
  // Use the provider's reported token limit; Luna has a known 1,050,000-token limit.
  const contextTokens = providerContextLimit(error, model);
  if (!contextTokens) return null;

  // This is a conservative UTF-8 fit, not a tokenizer calculation. Reserve output tokens plus
  // system/metadata bytes and a wrapper margin. A one-byte-per-token upper bound avoids assuming
  // English token density and therefore handles dense Unicode and source code conservatively.
  const metadataBytes = Buffer.byteLength(buildInput('', true), 'utf8');
  const reservedTokens = 8192 + Buffer.byteLength(system, 'utf8') + metadataBytes + 32_768;
  const remainingTokens = contextTokens - reservedTokens;
  if (remainingTokens <= 0) return null;

  let low = 1;
  let high = raw.length;
  let best = '';
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = raw.slice(0, middle);
    if (Buffer.byteLength(candidate, 'utf8') <= remainingTokens) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best.trim() || null;
}

function providerContextLimit(error: unknown, model: string): number | null {
  const details = error as {
    context_window?: unknown;
    error?: { context_window?: unknown; message?: unknown };
    message?: unknown;
  };
  const explicit = [
    details.context_window,
    details.error?.context_window,
    details.message,
    details.error?.message,
  ];
  for (const value of explicit) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const match = value.match(
        /(?:maximum context length is|context window of|max(?:imum)? context(?: length)?)[^0-9]*(\d[\d,]*)\s*tokens?/i,
      );
      if (match) return Number(match[1].replace(/,/g, ''));
    }
  }
  return model.toLowerCase().includes('luna') ? 1_050_000 : null;
}

function validateFullAnalysis(
  value: Record<string, unknown>,
  taxonomy: Array<{ name: string; aliases: string[]; kind: TechnologyInterestKind }>,
  article: { source?: { role?: string | null; eligibleDirections?: string[] | null } },
): FullAnalysisResult {
  const strings = [
    'displayHeadline',
    'shortSummary',
    'longSummary',
    'whyItMatters',
    'practicalValue',
  ];
  for (const key of strings)
    if (typeof value[key] !== 'string' || !(value[key] as string).trim())
      throw new Error(`${key} must be a non-empty string`);
  if (typeof value.isEnglish !== 'boolean') throw new Error('isEnglish must be boolean');
  for (const key of ['breakingChanges'])
    if (typeof value[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  for (const key of ['relevanceScore', 'qualityScore', 'urgencyScore'])
    if (
      typeof value[key] !== 'number' ||
      !Number.isFinite(value[key]) ||
      Number(value[key]) < 0 ||
      Number(value[key]) > 100
    )
      throw new Error(`${key} must be a score from 0 to 100`);
  if (!Object.values(ArticleMaterialType).includes(value.materialType as ArticleMaterialType))
    throw new Error('materialType is invalid');
  if (
    !Object.values(ContentClassification).includes(
      value.contentClassification as ContentClassification,
    )
  )
    throw new Error('contentClassification is invalid');
  for (const key of ['tags', 'technologySignals', 'interestSignals'])
    if (
      !Array.isArray(value[key]) ||
      (value[key] as unknown[]).some((x) => typeof x !== 'string' || !(x as string).trim())
    )
      throw new Error(`${key} must be a string array`);
  for (const key of ['releaseData', 'securityData'])
    if (value[key] !== null && (typeof value[key] !== 'object' || Array.isArray(value[key])))
      throw new Error(`${key} must be an object or null`);
  const affected = value.affectedTechnology;
  if (affected !== null && (typeof affected !== 'string' || !affected.trim()))
    throw new Error('affectedTechnology is invalid');
  const catalog = (signal: string, kind: TechnologyInterestKind) =>
    taxonomy.some(
      (item) =>
        item.kind === kind &&
        [item.name, ...item.aliases].some((n) => n.toLowerCase() === signal.trim().toLowerCase()),
    );
  if (
    (value.technologySignals as string[]).some(
      (x) => !catalog(x, TechnologyInterestKind.TECHNOLOGY),
    ) ||
    (value.interestSignals as string[]).some((x) => !catalog(x, TechnologyInterestKind.INTEREST))
  )
    throw new Error('taxonomy signal is not in catalog');
  if (
    typeof affected === 'string' &&
    !(value.technologySignals as string[]).some(
      (signal) => signal.trim().toLowerCase() === affected.trim().toLowerCase(),
    )
  )
    throw new Error('affectedTechnology must be present in technologySignals');
  const classification = value.contentClassification as ContentClassification;
  if (!value.isEnglish && classification !== ContentClassification.REJECTED)
    throw new Error('non-English content must be rejected');
  if (
    (classification === ContentClassification.PROTECT ||
      classification === ContentClassification.BOTH) &&
    (typeof affected !== 'string' || !catalog(affected, TechnologyInterestKind.TECHNOLOGY))
  )
    throw new Error('Protect requires affected technology');
  const rawProtect = value.protectContent;
  let protect: ProtectContent | null = null;
  if (rawProtect !== null) {
    if (!rawProtect || typeof rawProtect !== 'object' || Array.isArray(rawProtect))
      throw new Error('protectContent invalid');
    const p = rawProtect as Record<string, unknown>;
    if (
      typeof p.summary !== 'string' ||
      !p.summary.trim() ||
      !Array.isArray(p.evidence) ||
      !Array.isArray(p.actions) ||
      (p.evidence as unknown[]).some((x) => typeof x !== 'string' || !(x as string).trim()) ||
      (p.actions as unknown[]).some((x) => typeof x !== 'string' || !(x as string).trim())
    )
      throw new Error('protectContent invalid');
    protect = {
      summary: p.summary.trim(),
      evidence: (p.evidence as string[]).map((x) => x.trim()),
      actions: (p.actions as string[]).map((x) => x.trim()),
    };
  }
  return {
    isEnglish: value.isEnglish as boolean,
    displayHeadline: (value.displayHeadline as string).trim(),
    affectedTechnology: typeof affected === 'string' ? affected.trim() : null,
    shortSummary: (value.shortSummary as string).trim(),
    longSummary: (value.longSummary as string).trim(),
    whyItMatters: (value.whyItMatters as string).trim(),
    practicalValue: (value.practicalValue as string).trim(),
    protectContent: protect,
    tags: (value.tags as string[]).map((x) => x.trim()),
    relevanceScore: value.relevanceScore as number,
    qualityScore: value.qualityScore as number,
    materialType: value.materialType as ArticleMaterialType,
    urgencyScore: value.urgencyScore as number,
    breakingChanges: value.breakingChanges as boolean,
    releaseData: value.releaseData as Record<string, unknown> | null,
    securityData: value.securityData as Record<string, unknown> | null,
    technologySignals: (value.technologySignals as string[]).map((x) => x.trim()),
    interestSignals: (value.interestSignals as string[]).map((x) => x.trim()),
    contentClassification: classification,
  };
}
