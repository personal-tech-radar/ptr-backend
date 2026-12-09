import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import RssParser = require('rss-parser');
import { LoggingService } from '../../common/logging/logging.service';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { ArticlesService } from '../../articles/services/articles.service';
import { SourceType } from '../../sources/entities/source.entity';
import { SourcesService } from '../../sources/services/sources.service';
import { QueueService } from '../../queue/services/queue.service';
import { WebSourceFetcherService } from './web-source-fetcher.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import { parsePublicationDate } from '../../common/util/publication-date.util';
import { isGithubReleaseFeedUrl } from '../../sources/services/source-url-policy.util';
import { HttpService } from '../../common/http/http.service';
import {
  ContentExtractionService,
  hasTrustedPublicationDate,
  toContentExtractionMethod,
} from '../../sources/services/content-extraction.service';

type FeedItem = RssParser.Item & {
  'content:encoded'?: string;
  summary?: string;
};

const ANALYSIS_CUTOFF_HOURS = 78;
const MIN_SUBSTANTIVE_CONTENT_LENGTH = 400;

@Injectable()
export class FeedFetcherService {
  private readonly logger = new LoggingService(FeedFetcherService.name);
  private readonly parser = new RssParser({
    timeout: 15000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; PersonalTechRadar/1.0; +https://personalradar.dev)',
      Accept: 'application/rss+xml, application/xml, text/xml, */*',
    },
    requestOptions: {
      rejectUnauthorized: false,
    },
    customFields: {
      item: [['content:encoded', 'content:encoded']],
    },
  });

  constructor(
    private readonly sourcesService: SourcesService,
    private readonly articlesService: ArticlesService,
    private readonly queueService: QueueService,
    private readonly webSourceFetcherService: WebSourceFetcherService,
    private readonly metricsService: MetricsService,
    private readonly httpService: HttpService,
    private readonly contentExtractionService: ContentExtractionService,
  ) {}

  async cleanupTechnicalHistory(): Promise<void> {
    await this.sourcesService.cleanupTechnicalHistory();
  }

  async fetchSource(sourceId: string): Promise<void> {
    const source = await this.sourcesService.findOne(sourceId);
    if (isGithubReleaseFeedUrl(source.url)) {
      throw new Error('GitHub Releases are not supported as ingestible sources');
    }
    if (
      source.type !== SourceType.RSS &&
      source.type !== SourceType.ATOM &&
      source.type !== SourceType.WEB
    ) {
      throw new Error('Unsupported source type cannot be ingested');
    }
    this.logger.info(`Fetching source: ${source.name}`, { url: source.url });
    const attempt = await this.sourcesService.beginIngestionAttempt(sourceId);
    try {
      if (source.type === SourceType.WEB) {
        const count = await this.webSourceFetcherService.fetchSource(source, attempt.id);
        if (count === null) return;
        await this.sourcesService.recordIngestionSuccess(sourceId, attempt.id, count);
        return;
      }

      const feed = await this.parser.parseURL(source.url);
      let newCount = 0;

      for (const item of feed.items ?? []) {
        try {
          const created = await this.processItem(source.id, item as FeedItem);
          if (created) newCount++;
        } catch (err) {
          this.logger.error(`Failed to process item from ${source.name}`, err, {
            title: (item as FeedItem).title,
          });
        }
      }

      await this.sourcesService.updateLastChecked(sourceId);
      await this.sourcesService.recordIngestionSuccess(sourceId, attempt.id, newCount);
      this.logger.info(`Finished fetching ${source.name}`, { newCount });
    } catch (err) {
      this.logger.error(`Failed to fetch source ${source.name}`, err);
      await this.sourcesService.recordIngestionFailure(sourceId, attempt.id, err);
      throw err;
    }
  }

  private async processItem(sourceId: string, item: FeedItem): Promise<boolean> {
    const url = item.link ?? item.guid ?? '';
    if (!url || !item.title) return false;

    const urlHash = createHash('sha256').update(url).digest('hex');
    const titleHash = createHash('sha256').update(item.title.trim()).digest('hex');

    const existing = await this.articlesService.findByUrlHash(urlHash);
    if (existing) {
      await this.metricsService.increment('publications_deduplicated_total');
      return false;
    }

    const titleDuplicate = await this.articlesService.findByTitleHashInLastDays(titleHash, 7);

    let publishedAt = parsePublicationDate(item.isoDate ?? item.pubDate);
    let summaryFromFeed = (item as any).summary ?? item.contentSnippet ?? null;
    let rawContent = (item as any)['content:encoded'] ?? item.content ?? null;
    let contentExtractionMethod: import('../../articles/entities/article.entity').ContentExtractionMethod | undefined;

    // RSS descriptions are frequently only teasers. Enrich them from the canonical article
    // page, but keep the feed payload intact when the page is unavailable or non-substantive.
    if (url && this.needsCanonicalEnrichment(summaryFromFeed, rawContent)) {
      try {
        const response = await this.httpService.request<string>({
          method: 'GET',
          url,
          responseType: 'text',
        });
        const extraction = this.contentExtractionService.extract(response.data, url);
        if (extraction.success && extraction.textContent) {
          if (extraction.textContent.length > String(rawContent ?? '').length) {
            rawContent = extraction.content ?? extraction.textContent;
            summaryFromFeed = extraction.textContent.slice(0, 500);
            contentExtractionMethod = toContentExtractionMethod(extraction.method!);
          }
          if (!publishedAt && hasTrustedPublicationDate(extraction)) {
            publishedAt = parsePublicationDate(extraction.publishedAt);
          }
        } else {
          this.logger.info('Canonical RSS article rejected during enrichment', {
            url,
            reason: extraction.reason ?? 'unknown',
          });
        }
      } catch (err) {
        this.logger.info('Canonical RSS article enrichment unavailable', {
          url,
          error: (err as Error).message,
        });
      }
    }

    const now = new Date();
    const cutoff = new Date(now.getTime() - ANALYSIS_CUTOFF_HOURS * 60 * 60 * 1000);
    const isOutsideAnalysisWindow = !publishedAt || publishedAt < cutoff || publishedAt > now;

    const status = titleDuplicate ? ArticleStatus.DUPLICATE : ArticleStatus.NEW;

    const article = await this.articlesService.create({
      sourceId,
      title: item.title.trim(),
      url,
      urlHash,
      titleHash,
      author: (item as any).creator ?? (item as any).author ?? null,
      publishedAt,
      summaryFromFeed,
      rawContent,
      status,
      contentExtractionMethod,
    });

    if (status === ArticleStatus.NEW && !isOutsideAnalysisWindow) {
      await this.articlesService.updateStatus(article.id, ArticleStatus.PENDING_ANALYSIS);
      await this.queueService.addAnalyzeArticleJob(article.id);
    }

    return true;
  }

  private needsCanonicalEnrichment(summary: string | null, rawContent: string | null): boolean {
    const length = Math.max(summary?.replace(/<[^>]+>/g, ' ').trim().length ?? 0, rawContent?.replace(/<[^>]+>/g, ' ').trim().length ?? 0);
    return length < MIN_SUBSTANTIVE_CONTENT_LENGTH;
  }
}
