import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import { ChatCompletion } from 'openai/resources/chat/completions';
import * as path from 'path';
import { SourceRole, SourceType } from '../entities/source.entity';
import { SanitizedProviderError } from '../../common/error/sanitized-provider.error';
import { LoggingService } from '../../common/logging/logging.service';
import { getAiModel, getAiReasoningEffort } from '../../common/ai/ai-config';
import { isDisallowedSourcePath, isOperationalSourceUrl } from './source-url-policy.util';
import { completionJson } from '../../common/ai/completion.util';

export interface TaxonomySourceProposal {
  name: string;
  url: string;
  expectedSourceType: SourceType;
  reason: string;
  breadth: 'broad' | 'specialist';
  role?: SourceRole;
}

export interface RejectedTaxonomySourceProposal {
  url: string;
  reason: string;
}

const MAX_PROPOSALS = 5;
const TAXONOMY_MAX_COMPLETION_TOKENS = 4096;

const stringValue = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value.trim() : fallback;

@Injectable()
export class TaxonomySourceProposalService implements OnModuleInit {
  private readonly logger = new LoggingService(TaxonomySourceProposalService.name);
  private model = getAiModel();
  private readonly reasoningEffort = getAiReasoningEffort();
  private openai: OpenAI;
  private technologyPrompt = '';
  private interestPrompt = '';
  private retryRequestPrompt = '';
  // Kept as a testable compatibility seam for callers that inject a prompt directly.
  private prompt = '';

  constructor() {
    this.loadRequestPrompts();
  }

  onModuleInit(): void {
    this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.loadRequestPrompts();
  }

  private loadRequestPrompts(): void {
    this.interestPrompt = this.readRequiredPrompt('propose-taxonomy-sources.md');
    this.technologyPrompt = this.readRequiredPrompt('propose-technology-sources.md');
    this.retryRequestPrompt = this.readRequiredPrompt('propose-sources-retry-request.md');
  }

  private readRequiredPrompt(filename: string): string {
    const prompt = readFileSync(path.join(__dirname, '..', 'instructions', filename), 'utf8');
    if (!prompt.trim()) throw new Error(`Required AI prompt is missing or empty: ${filename}`);
    return prompt;
  }

  async propose(
    taxonomyName: string,
    taxonomyKind: string,
    rejectedProposals: RejectedTaxonomySourceProposal[] = [],
    options: { followUp?: boolean } = {},
  ): Promise<TaxonomySourceProposal[]> {
    const startedAt = Date.now();
    let parsed: { candidates?: unknown[] };
    let response: ChatCompletion | undefined;
    try {
      response = (await this.openai.chat.completions.create({
        model: this.model,
        reasoning_effort: this.reasoningEffort,
        messages:
          options.followUp || rejectedProposals.length > 0
            ? [
                {
                  role: 'system',
                  content: (this.prompt ||
                    (taxonomyKind === 'technology' ? this.technologyPrompt : this.interestPrompt)
                  ).replace('{{NAME}}', taxonomyName),
                },
                {
                  role: 'user',
                  content: this.retryRequestPrompt
                    .replace('{{KIND}}', taxonomyKind)
                    .replace('{{NAME}}', taxonomyName)
                    .replace(
                      '{{REJECTED_PROPOSALS}}',
                      rejectedProposals.map(({ url, reason }) => `- ${url}: ${reason}`).join('\n'),
                    ),
                },
              ]
            : [
                {
                  role: 'system',
                  content: (this.prompt ||
                    (taxonomyKind === 'technology' ? this.technologyPrompt : this.interestPrompt)
                  ).replace('{{NAME}}', taxonomyName),
                },
              ],
        response_format: { type: 'json_object' },
        max_completion_tokens: TAXONOMY_MAX_COMPLETION_TOKENS,
      })) as ChatCompletion;
      parsed = completionJson<{ candidates?: unknown[] }>(response, 'Taxonomy source proposal');
    } catch (error) {
      this.logger.info('OpenAI taxonomy proposal completion', {
        operation: 'taxonomy-source-proposal',
        outcome: 'error',
        model: response?.model ?? this.model,
        finishReason: response?.choices?.[0]?.finish_reason ?? null,
        latencyMs: Date.now() - startedAt,
        usage: response?.usage ?? null,
      });
      const status = this.providerStatus(error);
      throw new SanitizedProviderError({
        provider: 'openai',
        status,
        requestType: 'taxonomy-source-proposal',
        retryable: status === null || status === 429 || status >= 500,
      });
    }
    if (!Array.isArray(parsed.candidates)) {
      this.logProposalCompletion(response, 'rejected', startedAt);
      return [];
    }
    const proposals = parsed.candidates
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => ({
        name: stringValue(item.name),
        url: stringValue(item.url),
        expectedSourceType: item.expectedSourceType as SourceType,
        reason: stringValue(item.reason),
        breadth: item.breadth as TaxonomySourceProposal['breadth'],
        ...(isOperationalSourceUrl(stringValue(item.url))
          ? { role: SourceRole.OPERATIONAL }
          : Object.values(SourceRole).includes(item.role as SourceRole)
            ? { role: item.role as SourceRole }
            : {}),
      }))
      .filter(
        (item) =>
          item.name.length > 0 &&
          item.reason.length > 0 &&
          /^https?:\/\//i.test(item.url) &&
          !isDisallowedSourcePath(item.url) &&
          (item.breadth === 'broad' || item.breadth === 'specialist') &&
          (taxonomyKind === 'technology' || !item.role || item.role === SourceRole.EDITORIAL) &&
          Object.values(SourceType).includes(item.expectedSourceType),
      )
      .slice(0, MAX_PROPOSALS);
    this.logProposalCompletion(response, proposals.length > 0 ? 'model' : 'rejected', startedAt);
    return proposals;
  }

  private logProposalCompletion(
    response: ChatCompletion | undefined,
    outcome: 'model' | 'rejected',
    startedAt: number,
  ): void {
    this.logger.info('OpenAI taxonomy proposal completion', {
      operation: 'taxonomy-source-proposal',
      outcome,
      model: response?.model ?? this.model,
      finishReason: response?.choices?.[0]?.finish_reason ?? null,
      latencyMs: Date.now() - startedAt,
      usage: response?.usage ?? null,
    });
  }

  private providerStatus(error: unknown): number | null {
    if (!error || typeof error !== 'object') return null;
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
  }
}
