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

export interface ProtectBatchCandidate {
  articleId: string;
  sourceId?: string;
  publishedAt?: Date | string | null;
  isRelease?: boolean;
  protectEvidence?: string[];
  protectActions?: string[];
  title: string;
  affectedTechnology: string | null;
  securityData: Record<string, unknown> | null;
  summary: string;
  sourceRole: string;
  classificationEvidence: ProtectEvidence[];
  relevanceScore: number;
}

export interface ProtectBatchSelection {
  articleIds: string[];
  reasons: Record<string, string>;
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
      'Discover requires a concrete technical mechanism, design, implementation, incident lesson, or reproducible practice explicitly described in the SOURCE ARTICLE BODY excerpt. The body must explain what was built, changed, tested, operated, or learned in enough detail to be technically actionable; a topic, claim, conclusion, or named tool alone is insufficient.',
      'The SOURCE ARTICLE BODY outranks every generated field. Article summary, practicalValue, whyItMatters, tags, affectedTechnology, interests, and structured metadata are context only and must never establish discoverFit or upgrade an unsupported body claim.',
      'Set discoverFit=false for governance or risk statements, organizational or project-process debates, event marketing, advocacy, policy announcements, and aspirational recommendations that lack the required concrete source-body detail, even when they match a user interest and generated practicalValue claims actionability. This includes abstract AI moratorium or privacy-product announcements.',
      'Keep real incident reports, case studies, implementation stories, and reproducible engineering practices eligible for Discover when the SOURCE ARTICLE BODY itself contains their concrete mechanism, design, implementation, lesson, or steps.',
      'Release-only material is never Discover. A release qualifies for Protect only when the source contains concrete, source-supported security, breaking-change, migration, compatibility, or consequential maintenance evidence. Ordinary version, dependency, UI, or documentation changelogs fit neither section.',
      'protectFit is true when the supplied evidence contains a specific reliability, security, resilience, failure, maintenance, incident, defensive-engineering, or testing practice that mitigates regressions or quality risk. Testing practices qualify even when the article also presents a tool or AI opportunity. Do not infer Protect from generic claims that software is reliable, secure, production-ready, or important.',
      "If affectedTechnology is present, it must equal one of the user's selected technologies exactly; do not infer a related technology. Interest-scoped maintenance may qualify for Protect when its evidence is grounded and matches a selected interest.",
      'A publication may fit both sections. Set preferredDirection to the best single display section, or null when neither fit is supported.',
      'Freeform tags are weak labels and must not establish a fit without supporting title, summary, or structured metadata evidence.',
      'When protectFit is true, protectEvidence must contain exactly one concise object with type and a precise excerpt copied verbatim as one continuous fragment from the source article body, or an exact CVE identifier present in the body/securityData. The excerpt must not be a paraphrase, a rewritten sentence with a version inserted, or HTML. For a security release, a single exact CVE identifier is valid, for example {"type":"security","excerpt":"CVE-2026-143941"}; "This release fixes multiple security vulnerabilities" is bad when that sentence is not in the source. For reliability or maintenance, choose a short source phrase stating the concrete impact, such as "keep replica set containers running" or "reconnect isolated networks". Do not use generic AI implications or freeform tags. Without concrete evidence, return protectFit false and protectEvidence [].',
      'For a structured security release with persisted protectContent.evidence, reuse one exact non-empty evidence excerpt verbatim when it is present in the source body/securityData; never replace it with a generic claim such as "signed release" or "security update". The persisted excerpt still requires the exact source-corpus check.',
      'For a boot failure, choose a short exact source heading or sentence without HTML or placeholders, such as "A dynamic zone that lists a missing component now stops boot"; do not rewrite it as a generic boot-failure claim.',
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

  async selectProtectBatch(
    candidates: ProtectBatchCandidate[],
    limit: number,
  ): Promise<ProtectBatchSelection> {
    if (limit <= 0 || candidates.length === 0) return { articleIds: [], reasons: {} };
    const bounded = candidates.slice(0, 100);
    const candidateById = new Map(bounded.map((candidate) => [candidate.articleId, candidate]));
    const prompt = [
      'Select Protect publications for a personal technology digest from the complete candidate set below.',
      `Select at most ${limit} items. Group publications that describe the same underlying CVE set, vulnerability, incident, fix, or release-family change and select at most one representative per group.`,
      "Prefer verified security advisories and actionable CVEs affecting the user's exact selected technologies over ordinary maintenance or feature release notes. Next consider consequential breaking changes, migration risks, incidents and specific reliability fixes. Never spend a limited slot on a routine release while a materially stronger security item is available.",
      'For security releases describing the same event, prefer the candidate with concrete persisted Protect actions when relevance and quality are otherwise close.',
      'Return fewer than the limit when remaining items are ordinary vendor maintenance changelogs without broadly consequential risk or clear reader action; do not pad Protect.',
      'Use only supplied evidence; return selected article IDs in ranked order and a brief reason for each.',
      'Return exactly one JSON object: {"selections":[{"articleId":"...","reason":"..."}]}.',
      `Section limit: ${limit}`,
      `Candidates:\n${bounded
        .map(
          (candidate, index) =>
            `${index + 1}. articleId=${candidate.articleId}\ntitle=${candidate.title}\naffectedTechnology=${candidate.affectedTechnology ?? 'none'}\nsecurityData=${JSON.stringify(candidate.securityData ?? {})}\nsummary=${candidate.summary || 'none'}\nsourceRole=${candidate.sourceRole || 'unknown'}\nisRelease=${candidate.isRelease === true}\npersistedProtectEvidence=${JSON.stringify(candidate.protectEvidence ?? [])}\npersistedProtectActions=${JSON.stringify(candidate.protectActions ?? [])}\nclassificationEvidence=${JSON.stringify(candidate.classificationEvidence)}\nrelevanceScore=${candidate.relevanceScore}`,
        )
        .join('\n\n')}`,
    ].join('\n');

    try {
      const response = await this.openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        max_tokens: Math.max(250, limit * 100),
        response_format: { type: 'json_object' },
      });
      const raw = response.choices[0]?.message?.content?.trim() ?? '';
      const parsed = JSON.parse(raw) as { selections?: unknown };
      const selections = Array.isArray(parsed.selections) ? parsed.selections : [];
      const articleIds: string[] = [];
      const reasons: Record<string, string> = {};
      for (const selection of selections) {
        if (!selection || typeof selection !== 'object') continue;
        const articleId = String((selection as { articleId?: unknown }).articleId ?? '');
        if (!candidateById.has(articleId) || articleIds.includes(articleId)) continue;
        articleIds.push(articleId);
        reasons[articleId] = String((selection as { reason?: unknown }).reason ?? '').trim();
        if (articleIds.length >= limit) break;
      }
      // An empty or malformed model answer must not make a valid digest empty.
      return articleIds.length > 0
        ? this.dedupeProtectSelection(articleIds, reasons, bounded, limit)
        : this.fallbackProtectBatch(bounded, limit);
    } catch (err) {
      this.logger.warn(
        `Protect batch selection failed; using deterministic fallback: ${String(err)}`,
      );
      return this.fallbackProtectBatch(bounded, limit);
    }
  }

  private fallbackProtectBatch(
    candidates: ProtectBatchCandidate[],
    limit: number,
  ): ProtectBatchSelection {
    const ranked = [...candidates].sort((a, b) => {
      const security = (candidate: ProtectBatchCandidate) =>
        Object.keys(candidate.securityData ?? {}).length > 0 ? 100 : 0;
      const actions = (candidate: ProtectBatchCandidate) =>
        candidate.isRelease && candidate.protectActions?.length ? 10 : 0;
      return (
        security(b) + actions(b) + b.relevanceScore - (security(a) + actions(a) + a.relevanceScore)
      );
    });
    return this.dedupeProtectSelection(
      ranked.map((candidate) => candidate.articleId),
      Object.fromEntries(
        ranked.map((candidate) => [candidate.articleId, 'Deterministic Protect ranking.']),
      ),
      ranked,
      limit,
    );
  }

  private dedupeProtectSelection(
    requestedIds: string[],
    reasons: Record<string, string>,
    candidates: ProtectBatchCandidate[],
    limit: number,
  ): ProtectBatchSelection {
    const byId = new Map(candidates.map((candidate) => [candidate.articleId, candidate]));
    const selected: ProtectBatchCandidate[] = [];
    const addIfDistinct = (candidate: ProtectBatchCandidate): void => {
      if (
        !Number.isFinite(candidate.relevanceScore) ||
        selected.length >= limit ||
        selected.some(
          (item) =>
            item.articleId === candidate.articleId || this.sameProtectEvent(item, candidate),
        )
      ) {
        return;
      }
      selected.push(candidate);
    };
    // Keep model priority intact, then fill freed slots from the ranked eligible candidates.
    const requestedCandidates = requestedIds
      .map((articleId) => byId.get(articleId))
      .filter((candidate): candidate is ProtectBatchCandidate => Boolean(candidate));
    for (const articleId of requestedIds) {
      const candidate = byId.get(articleId);
      if (candidate) addIfDistinct(candidate);
    }
    if (selected.length < requestedCandidates.length) {
      for (const candidate of candidates) addIfDistinct(candidate);
    }
    return {
      articleIds: selected.map((candidate) => candidate.articleId),
      reasons: Object.fromEntries(
        selected.map((candidate) => [
          candidate.articleId,
          reasons[candidate.articleId] ?? 'Distinct Protect event.',
        ]),
      ),
    };
  }

  private sameProtectEvent(left: ProtectBatchCandidate, right: ProtectBatchCandidate): boolean {
    if (!this.nearPublishedDate(left.publishedAt, right.publishedAt)) return false;
    const leftCves = this.extractCves(left);
    const rightCves = this.extractCves(right);
    if (leftCves.size === 0 || rightCves.size === 0) return false;
    let intersection = 0;
    for (const cve of leftCves) if (rightCves.has(cve)) intersection++;
    return intersection / Math.min(leftCves.size, rightCves.size) >= 0.7;
  }

  private extractCves(candidate: ProtectBatchCandidate): Set<string> {
    const matches = JSON.stringify(candidate.securityData ?? {}).match(/CVE-\d{4}-\d{4,}/gi) ?? [];
    return new Set(matches.map((cve) => cve.toLowerCase()));
  }

  private nearPublishedDate(
    left: Date | string | null | undefined,
    right: Date | string | null | undefined,
  ): boolean {
    if (!left || !right) return false;
    const leftTime = new Date(left).getTime();
    const rightTime = new Date(right).getTime();
    return (
      Number.isFinite(leftTime) &&
      Number.isFinite(rightTime) &&
      Math.abs(leftTime - rightTime) <= 7 * 24 * 60 * 60 * 1000
    );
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
    const normalizedSecurityCorpus = this.normalizeSourceText(
      [analysis.article.rawContent, JSON.stringify(analysis.securityData ?? {})]
        .filter(Boolean)
        .join(' '),
    );
    return evidence.some((item) => {
      const excerpt = this.normalizeSourceText(item.excerpt);
      const concretePattern: Record<ProtectEvidence['type'], RegExp> = {
        security:
          /cve|vulnerab|exploit|attack|authenticat|encrypt|permission|secret|inject\w*|code execution|unauthoriz\w*|privileg\w*|access control|use after free/,
        reliability:
          /outage|failure|timeout|latency|error budget|retry|backoff|recovery|failover|incident|replica set.*containers? running|reconnect.*isolated networks?|stops boot|refuses to boot|failed with a 500 error/,
        testing: /test|load|stress|chaos|benchmark|failure|timeout|latency/,
        incident: /incident|outage|breach|failure|rollback|postmortem|degrad/,
        maintenance: /upgrade|rollback|deprecat|migration|patch|backward compat|maintenance/,
        defensive: /monitor|alert|rate limit|circuit breaker|backoff|recovery|guard|mitigat/,
      };
      const evidenceCorpus = item.type === 'security' ? normalizedSecurityCorpus : normalizedCorpus;
      const exact = evidenceCorpus.includes(excerpt);
      return (
        exact &&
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
