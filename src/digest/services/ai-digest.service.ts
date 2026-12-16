import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import { ChatCompletion } from 'openai/resources/chat/completions';
import * as path from 'path';
import { LoggingService } from '../../common/logging/logging.service';
import { completionJson } from '../../common/ai/completion.util';
import { getAiModel, getAiReasoningEffort } from '../../common/ai/ai-config';
import { DigestType } from '../entities/digest.entity';
import { DigestDirection } from '../entities/digest-item.entity';
import { ContentClassification } from '../../ai-analysis/entities/article-analysis.entity';

export interface PersonalDigestBatchResponse {
  discoverArticleIds: string[];
  protectArticleIds: string[];
  intro: string;
}
export interface PersonalDigestBatchCandidate {
  articleId: string;
  isCandidate: boolean;
  sourceId: string;
  sourceName: string;
  title: string;
  originalTitle: string;
  globalClassification: ContentClassification;
  sourceRole: string | null;
  sourceEligibleDirections: string[] | null;
  affectedTechnology: string | null;
  protectEvidence: string[];
  protectActions: string[];
  protectSummary: string | null;
  publishedAt: string | null;
  shortSummary: string;
  longSummary: string;
  technologySignals: string[];
  interestSignals: string[];
  relevanceScore: number | null;
  qualityScore: number | null;
  finalScore: number | null;
  allowedDirections: DigestDirection[];
  historicalDirection: DigestDirection | null;
}
export interface PersonalDigestBatchWindow {
  periodStart: string;
  periodEnd: string;
  timezone: string;
}

@Injectable()
export class AiDigestService implements OnModuleInit {
  private readonly logger = new LoggingService(AiDigestService.name);
  private model = getAiModel();
  private readonly reasoningEffort = getAiReasoningEffort();
  private openai: OpenAI;
  private readonly dailyPrompt: string;
  private readonly weeklyPrompt: string;

  constructor() {
    this.dailyPrompt = this.readRequired(
      path.join(__dirname, '..', 'instructions', 'assemble-daily-digest.md'),
    );
    this.weeklyPrompt = this.readRequired(
      path.join(__dirname, '..', 'instructions', 'assemble-weekly-digest.md'),
    );
  }
  onModuleInit(): void {
    this.openai = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      maxRetries: 0,
      timeout: 60_000,
    });
  }

  async assemblePersonalDigest(
    type: DigestType,
    profile: { interests: string[]; technologies: string[] },
    candidates: PersonalDigestBatchCandidate[],
    limits: { discover: number; protect: number },
    window: PersonalDigestBatchWindow,
  ): Promise<PersonalDigestBatchResponse> {
    if (candidates.length === 0)
      return { discoverArticleIds: [], protectArticleIds: [], intro: '' };
    const requestCandidates = candidates.map((candidate, candidateIndex) => ({
      ...candidate,
      candidateIndex,
    }));
    const input = JSON.stringify({
      digestType: type,
      profile,
      limits,
      window,
      candidates: requestCandidates,
    });
    const request = (content: string) => ({
      model: this.model,
      reasoning_effort: this.reasoningEffort,
      messages: [
        {
          role: 'system' as const,
          content: type === DigestType.WEEKLY ? this.weeklyPrompt : this.dailyPrompt,
        },
        { role: 'user' as const, content },
      ],
      max_completion_tokens: 8192,
      response_format: {
        type: 'json_schema' as const,
        json_schema: {
          name: 'personal_digest_selection',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              discoverCandidateIndexes: indexArraySchema(candidates.length, limits.discover),
              protectCandidateIndexes: indexArraySchema(candidates.length, limits.protect),
              intro: { type: 'string' },
            },
            required: ['discoverCandidateIndexes', 'protectCandidateIndexes', 'intro'],
            additionalProperties: false,
          },
        },
      },
    });
    let response: ChatCompletion;
    response = (await this.openai.chat.completions.create(request(input))) as ChatCompletion;
    const parsed = completionJson<Record<string, unknown>>(response, 'Personal digest assembly');
    const discover = validateIndexes(
      parsed.discoverCandidateIndexes,
      requestCandidates,
      DigestDirection.DISCOVER,
      limits.discover,
      type === DigestType.DAILY,
    );
    const protect = validateIndexes(
      parsed.protectCandidateIndexes,
      requestCandidates,
      DigestDirection.PROTECT,
      limits.protect,
      type === DigestType.DAILY,
    );
    if (discover.some((id) => protect.includes(id)))
      throw new Error('Digest sections must not contain the same article');
    if (typeof parsed.intro !== 'string') throw new Error('Digest intro must be a string');
    const intro = parsed.intro.trim();
    if (discover.length + protect.length > 0 !== intro.length > 0)
      throw new Error('Digest intro presence does not match selected items');
    this.logger.info('OpenAI digest completion', {
      operation: `digest-assembly:${type}`,
      outcome: 'model',
      model: response.model ?? this.model,
      usage: response.usage ?? null,
      attempt: 1,
    });
    return { discoverArticleIds: discover, protectArticleIds: protect, intro };
  }

  private readRequired(filePath: string): string {
    const prompt = readFileSync(filePath, 'utf8');
    if (!prompt.trim())
      throw new Error(`Required AI prompt is missing or empty: ${path.basename(filePath)}`);
    return prompt;
  }
}

function indexArraySchema(candidateCount: number, limit: number): Record<string, unknown> {
  return {
    type: 'array',
    minItems: 0,
    maxItems: limit,
    items: {
      type: 'integer',
      minimum: 0,
      maximum: candidateCount - 1,
    },
  };
}

function validateIndexes(
  value: unknown,
  candidates: PersonalDigestBatchCandidate[],
  direction: DigestDirection,
  limit: number,
  enforceCandidateQuota: boolean,
): string[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (item) =>
        !Number.isInteger(item) || (item as number) < 0 || (item as number) >= candidates.length,
    ) ||
    value.length > limit ||
    new Set(value).size !== value.length
  )
    throw new Error(`${direction}CandidateIndexes are invalid or exceed the section limit`);
  let candidateCount = 0;
  return (value as number[]).map((candidateIndex) => {
    const candidate = candidates[candidateIndex];
    if (!candidate || !candidate.allowedDirections.includes(direction))
      throw new Error(
        `${direction} selection contains an unknown, invalid, or wrong-section candidate index`,
      );
    if (enforceCandidateQuota && candidate.isCandidate && ++candidateCount > 2)
      throw new Error(`${direction} contains more than two candidate-source publications`);
    return candidate.articleId;
  });
}
