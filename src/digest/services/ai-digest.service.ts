import { Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import * as path from 'path';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { LoggingService } from '../../common/logging/logging.service';
import { DigestType } from '../entities/digest.entity';
import { DigestDirection } from '../entities/digest-item.entity';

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
  ): Promise<DigestDirection> {
    const prompt = [
      'Classify this technology publication for one personal radar section.',
      'Return exactly one JSON object and no markdown: {"direction":"discover"} or {"direction":"protect"}.',
      'Discover means emerging capabilities, tools, techniques, and opportunities.',
      'Protect means reliability, security, risks, maintenance, and defensive engineering.',
      `User interests: ${interests.join(', ') || 'none'}`,
      `User technologies: ${technologies.join(', ') || 'none'}`,
      `Article summary: ${analysis.longSummary ?? analysis.shortSummary ?? analysis.article.summaryFromFeed ?? ''}`,
    ].join('\n');

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.openai.chat.completions.create({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          max_tokens: 30,
          response_format: { type: 'json_object' },
        });
        const raw = response.choices[0]?.message?.content?.trim() ?? '';
        const direction = (JSON.parse(raw) as { direction?: unknown }).direction;
        if (direction === DigestDirection.DISCOVER || direction === DigestDirection.PROTECT) {
          return direction;
        }
        throw new Error(`Invalid digest direction: ${String(direction)}`);
      } catch (err) {
        lastError = err;
        this.logger.warn(`Digest direction classification attempt ${attempt + 1} failed`);
      }
    }
    throw new Error(`Unable to classify digest direction after retry: ${String(lastError)}`);
  }

  private fallbackIntro(type: DigestType): string {
    return type === DigestType.WEEKLY
      ? "This week's selection covers key engineering topics across backend architecture, infrastructure, and AI engineering."
      : "Today's selection covers key engineering topics across backend architecture, infrastructure, and AI engineering.";
  }
}
