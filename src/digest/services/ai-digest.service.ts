import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import * as path from 'path';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { LoggingService } from '../../common/logging/logging.service';
import { DigestType } from '../entities/digest.entity';
import { DigestDirection } from '../entities/digest-item.entity';

export interface ProtectEvidence {
  type: 'security' | 'reliability' | 'testing' | 'incident' | 'maintenance' | 'defensive';
  excerpt: string;
}

export interface DigestDirectionClassification {
  discoverFit: boolean;
  protectFit: boolean;
  protectEvidence: ProtectEvidence[];
  preferredDirection: DigestDirection | null;
}

@Injectable()
export class AiDigestService implements OnModuleInit {
  private readonly logger = new LoggingService(AiDigestService.name);
  private openai: OpenAI;
  private readonly prompts = new Map<DigestType, string>();

  onModuleInit(): void {
    this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.loadPrompt(DigestType.DAILY, 'generate-daily-intro.txt');
    this.loadPrompt(DigestType.WEEKLY, 'generate-weekly-intro.txt');
  }

  private loadPrompt(type: DigestType, filename: string): void {
    try {
      const filePath = path.join(__dirname, '..', 'instructions', filename);
      this.prompts.set(type, readFileSync(filePath, 'utf8'));
    } catch (err) {
      this.logger.error(`Failed to load prompt file: ${filename}`, err);
      this.prompts.set(type, '');
    }
  }

  async generateIntro(type: DigestType, selected: ArticleAnalysis[]): Promise<string> {
    const template = this.prompts.get(type) ?? '';
    if (!template) {
      return this.fallbackIntro(type);
    }

    const articlesList = selected
      .map((analysis, i) => {
        const article = analysis.article;
        const tags = analysis.tags?.join(', ') ?? '';
        return `${i + 1}. "${article.title}" — ${article.source?.name ?? ''} [${tags}]`;
      })
      .join('\n');

    const prompt = template.replace('{{ARTICLES_LIST}}', articlesList);

    try {
      const response = await this.openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.4,
        max_tokens: 150,
      });
      const text = response.choices[0]?.message?.content?.trim() ?? '';
      return text || this.fallbackIntro(type);
    } catch (err) {
      this.logger.error('Failed to generate digest intro via OpenAI', err);
      return this.fallbackIntro(type);
    }
  }

  async classifyDirection(
    analysis: ArticleAnalysis,
    interests: string[],
    technologies: string[],
  ): Promise<DigestDirectionClassification> {
    const prompt = [
      'Classify this technology publication for the two personal radar sections.',
      'Return exactly one JSON object and no markdown: {"discoverFit":true,"protectFit":false,"protectEvidence":[],"preferredDirection":"discover"}.',
      'discoverFit is true when the supplied evidence supports emerging capabilities, tools, techniques, or opportunities.',
      'discoverFit requires substantive engineering relevance and a concrete technical application. Policy, governance, advocacy, or opinion pieces without implementation details are not Discover, including abstract AI moratorium or privacy-product announcements.',
      'Release-only material is never Discover. A release qualifies for Protect only when the source contains concrete, source-supported security, breaking-change, migration, compatibility, or consequential maintenance evidence. Ordinary version, dependency, UI, or documentation changelogs fit neither section.',
      'protectFit is true when the supplied evidence contains a specific reliability, security, resilience, failure, maintenance, incident, defensive-engineering, or testing practice that mitigates regressions or quality risk. Testing practices qualify even when the article also presents a tool or AI opportunity. Do not infer Protect from generic claims that software is reliable, secure, production-ready, or important.',
      'If affectedTechnology is present, it must equal one of the user\'s selected technologies exactly; do not infer a related technology. Interest-scoped maintenance may qualify for Protect when its evidence is grounded and matches a selected interest.',
      'A publication may fit both sections. Set preferredDirection to the best single display section, or null when neither fit is supported.',
      'Freeform tags are weak labels and must not establish a fit without supporting title, summary, or structured metadata evidence.',
      'When protectFit is true, protectEvidence must contain exactly one concise object with type and a precise excerpt copied from the article title/body or structured securityData, for example {"type":"testing","excerpt":"load testing exposed timeout failures"}. Do not use generic AI implications or freeform tags. Without concrete evidence, return protectFit false and protectEvidence [].',
      `User interests: ${interests.join(', ') || 'none'}`,
      `User technologies: ${technologies.join(', ') || 'none'}`,
      `Article title: ${analysis.article.title}`,
      `Source role: ${analysis.article.source?.role ?? 'unknown'}`,
      `Source eligible directions: ${analysis.article.source?.eligibleDirections?.join(', ') || 'unknown'}`,
      `Source preferred direction: ${analysis.article.source?.preferredDirection ?? 'none'}`,
      `Source article body excerpt (use this as the evidence source, up to 5000 characters): ${analysis.article.rawContent?.slice(0, 5000) || 'none'}`,
      `Affected technology (use only as supporting context, not as evidence): ${analysis.affectedTechnology ?? 'none'}`,
      `Article summary: ${analysis.longSummary ?? analysis.shortSummary ?? analysis.article.summaryFromFeed ?? ''}`,
      `Freeform tags: ${analysis.tags?.join(', ') || 'none'}`,
      `Structured analysis metadata: ${JSON.stringify({
        materialType: analysis.materialType,
        breakingChanges: analysis.breakingChanges,
        urgencyScore: analysis.urgencyScore,
        evergreen: analysis.evergreen,
        releaseData: analysis.releaseData,
        securityData: analysis.securityData,
        protectContent: analysis.protectContent,
      })}`,
    ].join('\n');

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.openai.chat.completions.create({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          max_tokens: 350,
          response_format: { type: 'json_object' },
        });
        const choice = response.choices[0];
        if (choice?.finish_reason === 'length') {
          this.logger.warn(`Digest direction classification attempt ${attempt + 1} was truncated`);
          throw new Error('Digest direction classification response was truncated');
        }
        const raw = choice?.message?.content?.trim() ?? '';
        const parsed = JSON.parse(raw) as {
          discoverFit?: unknown;
          protectFit?: unknown;
          protectEvidence?: unknown;
          preferredDirection?: unknown;
          direction?: unknown;
        };
        const legacyDirection =
          parsed.direction === DigestDirection.DISCOVER ||
          parsed.direction === DigestDirection.PROTECT
            ? parsed.direction
            : null;
        const result: DigestDirectionClassification = {
          discoverFit: parsed.discoverFit === true || legacyDirection === DigestDirection.DISCOVER,
          protectFit: parsed.protectFit === true || legacyDirection === DigestDirection.PROTECT,
          protectEvidence: this.parseProtectEvidence(parsed.protectEvidence),
          preferredDirection:
            parsed.preferredDirection === DigestDirection.DISCOVER ||
            parsed.preferredDirection === DigestDirection.PROTECT
              ? parsed.preferredDirection
              : legacyDirection,
        };
        if (
          result.protectFit &&
          !this.hasGroundedProtectEvidence(analysis, result.protectEvidence)
        ) {
          result.protectFit = false;
          result.protectEvidence = [];
          if (result.preferredDirection === DigestDirection.PROTECT) {
            result.preferredDirection = result.discoverFit ? DigestDirection.DISCOVER : null;
          }
        }
        if (
          result.discoverFit &&
          result.protectFit &&
          result.protectEvidence.some((item) => item.type === 'testing')
        ) {
          result.preferredDirection = DigestDirection.PROTECT;
        }
        if (!result.discoverFit && !result.protectFit) {
          return result;
        }
        if (!result.preferredDirection) {
          result.preferredDirection = result.protectFit
            ? DigestDirection.PROTECT
            : DigestDirection.DISCOVER;
        }
        if (
          (result.preferredDirection === DigestDirection.DISCOVER && result.discoverFit) ||
          (result.preferredDirection === DigestDirection.PROTECT && result.protectFit)
        ) {
          return result;
        }
        throw new Error('Invalid digest direction classification');
      } catch (err) {
        lastError = err;
        this.logger.warn(`Digest direction classification attempt ${attempt + 1} failed`);
      }
    }
    throw new Error(`Unable to classify digest direction after retry: ${String(lastError)}`);
  }

  private parseProtectEvidence(value: unknown): ProtectEvidence[] {
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item): item is { type?: unknown; excerpt?: unknown } =>
          Boolean(item) && typeof item === 'object',
      )
      .map((item) => ({ type: item.type, excerpt: String(item.excerpt ?? '').trim() }))
      .filter(
        (item): item is ProtectEvidence =>
          typeof item.type === 'string' &&
          ['security', 'reliability', 'testing', 'incident', 'maintenance', 'defensive'].includes(
            item.type,
          ) &&
          item.excerpt.length >= 8,
      )
      .slice(0, 2);
  }

  private hasGroundedProtectEvidence(
    analysis: ArticleAnalysis,
    evidence: ProtectEvidence[],
  ): boolean {
    const corpus = [
      analysis.article.title,
      analysis.article.rawContent,
      analysis.article.summaryFromFeed,
      JSON.stringify(analysis.securityData ?? {}),
    ]
      .filter(Boolean)
      .join(' ')
      .toString();
    const normalizedCorpus = this.normalizeSourceText(corpus);
    return evidence.some((item) => {
      const excerpt = this.normalizeSourceText(item.excerpt);
      const concretePattern: Record<ProtectEvidence['type'], RegExp> = {
        security: /cve|vulnerab|exploit|attack|authenticat|encrypt|permission|secret|injection/,
        reliability:
          /outage|failure|timeout|latency|error budget|retry|backoff|recovery|failover|incident/,
        testing: /test|load|stress|chaos|benchmark|failure|timeout|latency/,
        incident: /incident|outage|breach|failure|rollback|postmortem|degrad/,
        maintenance: /upgrade|rollback|deprecat|migration|patch|backward compat|maintenance/,
        defensive: /monitor|alert|rate limit|circuit breaker|backoff|recovery|guard|mitigat/,
      };
      const exact = normalizedCorpus.includes(excerpt);
      const excerptTokens = excerpt.split(' ').filter(Boolean);
      const corpusTokens = normalizedCorpus.split(' ').filter(Boolean);
      const nearExact =
        excerptTokens.length >= 4 &&
        excerptTokens.every((token, tokenIndex) => {
          const sourceIndex = corpusTokens.indexOf(token);
          if (sourceIndex < 0) return false;
          const previous = excerptTokens
            .slice(0, tokenIndex)
            .map((value) => corpusTokens.indexOf(value))
            .filter((value) => value >= 0)
            .pop();
          return previous === undefined || sourceIndex > previous;
        });
      return (
        (exact || nearExact) &&
        concretePattern[item.type].test(excerpt) &&
        !/^(reliable|reliability|secure|security|production-ready|important)( production)?$/.test(
          excerpt,
        )
      );
    });
  }

  private normalizeSourceText(value: string): string {
    return value
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_match, entity: string) => {
        const lower = entity.toLowerCase();
        if (lower === 'amp') return '&';
        if (lower === 'lt') return '<';
        if (lower === 'gt') return '>';
        if (lower === 'quot') return '"';
        if (lower === 'apos') return "'";
        if (lower === 'nbsp') return ' ';
        const numeric = lower.startsWith('#x')
          ? Number.parseInt(lower.slice(2), 16)
          : Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : ' ';
      })
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  private fallbackIntro(type: DigestType): string {
    return type === DigestType.WEEKLY
      ? "This week's selection covers key engineering topics across backend architecture, infrastructure, and AI engineering."
      : "Today's selection covers key engineering topics across backend architecture, infrastructure, and AI engineering.";
  }
}
