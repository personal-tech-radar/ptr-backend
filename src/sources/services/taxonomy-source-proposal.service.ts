import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import * as path from 'path';
import { SourceRole, SourceType } from '../entities/source.entity';
import { SanitizedProviderError } from '../../common/error/sanitized-provider.error';
import { isDisallowedSourcePath, isOperationalSourceUrl } from './source-url-policy.util';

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

const stringValue = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value.trim() : fallback;

@Injectable()
export class TaxonomySourceProposalService implements OnModuleInit {
  private openai: OpenAI;
  private technologyPrompt = '';
  private interestPrompt = '';
  // Kept as a testable compatibility seam for callers that inject a prompt directly.
  private prompt = '';

  onModuleInit(): void {
    this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.interestPrompt = readFileSync(
      path.join(__dirname, '..', 'instructions', 'propose-taxonomy-sources.txt'),
      'utf8',
    );
    this.technologyPrompt = readFileSync(
      path.join(__dirname, '..', 'instructions', 'propose-technology-sources.txt'),
      'utf8',
    );
  }

  async propose(
    taxonomyName: string,
    taxonomyKind: string,
    rejectedProposals: RejectedTaxonomySourceProposal[] = [],
  ): Promise<TaxonomySourceProposal[]> {
    let response: Awaited<ReturnType<OpenAI['chat']['completions']['create']>>;
    try {
      response = await this.openai.chat.completions.create({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content:
              this.prompt ||
              (taxonomyKind === 'technology' ? this.technologyPrompt : this.interestPrompt),
          },
          {
            role: 'user',
            content: [
              `Kind: ${taxonomyKind}`,
              `Name: ${taxonomyName}`,
              rejectedProposals.length > 0
                ? `First-round rejected URLs and reasons (return different canonical editorial URLs only):\n${rejectedProposals.map(({ url, reason }) => `- ${url}: ${reason}`).join('\n')}`
                : 'No first-round candidate was verified as an editorial source. Return different canonical editorial feed or listing URLs only.',
            ].join('\n'),
          },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      });
    } catch (error) {
      const status = this.providerStatus(error);
      throw new SanitizedProviderError({
        provider: 'openai',
        status,
        requestType: 'taxonomy-source-proposal',
        retryable: status === null || status === 429 || status >= 500,
      });
    }
    const raw = response.choices[0]?.message?.content ?? '{}';
    const parsed = JSON.parse(raw) as { candidates?: unknown[] };
    if (!Array.isArray(parsed.candidates)) return [];
    return parsed.candidates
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
  }

  private providerStatus(error: unknown): number | null {
    if (!error || typeof error !== 'object') return null;
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
  }
}
