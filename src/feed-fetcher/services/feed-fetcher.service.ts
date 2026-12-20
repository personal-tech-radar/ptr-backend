import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import RssParser = require('rss-parser');
import { LoggingService } from '../../common/logging/logging.service';
import { ArticleSkipReason, ArticleStatus } from '../../articles/entities/article.entity';
import { getArticleSkipReason } from '../../articles/article-date-policy';
import { ArticlesService } from '../../articles/services/articles.service';
import { SourceType } from '../../sources/entities/source.entity';
import { SourcesService } from '../../sources/services/sources.service';
import { QueueService } from '../../queue/services/queue.service';
import { WebSourceFetcherService } from './web-source-fetcher.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import { parsePublicationDate } from '../../common/util/publication-date.util';
import { HttpService } from '../../common/http/http.service';
import {
  ContentExtractionService,
  hasTrustedPublicationDate,
  toContentExtractionMethod,
} from '../../sources/services/content-extraction.service';
import {
  ARTICLE_FETCH_TIMEOUT_MS,
  ARTICLE_MAX_RESPONSE_BYTES,
  hasNonHtmlArticleExtension,
  getContentType,
  isHtmlArticleContentType,
  isOptionalArticleIngestStatus,
  isArticleIngestWarningLogged,
} from '../../common/util/article-ingest.util';

type FeedItem = RssParser.Item & {
  'content:encoded'?: string;
  summary?: string;
};

export type FetchSourceResult =
  | { outcome: 'skipped'; reason: 'source_missing'; sourceId: string }
  | { outcome: 'completed'; sourceId: string; newCount: number };

export interface TechnicalHistoryCleanupResult {
  outcome: 'completed';
  cutoff: Date;
  removed: {
    ingestionAttempts: number;
    discoveryQuotaRecords: number;
    discoveryRequests: number;
  };
}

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

  async cleanupTechnicalHistory(): Promise<TechnicalHistoryCleanupResult> {
    return this.sourcesService.cleanupTechnicalHistory();
  }

  async fetchSource(sourceId: string): Promise<FetchSourceResult> {
    let source: Awaited<ReturnType<SourcesService['findOne']>>;
    try {
      source = await this.sourcesService.findOne(sourceId);
    } catch (error) {
      if (error instanceof NotFoundException) {
        this.logger.info('Source missing; ingestion job skipped', { sourceId });
        return { outcome: 'skipped', reason: 'source_missing', sourceId };
      }
      throw error;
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
        if (count === null) return { outcome: 'completed', sourceId, newCount: 0 };
        await this.sourcesService.recordIngestionSuccess(sourceId, attempt.id, count);
        return { outcome: 'completed', sourceId, newCount: count };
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
      return { outcome: 'completed', sourceId, newCount };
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
    let contentExtractionMethod:
      | import('../../articles/entities/article.entity').ContentExtractionMethod
      | undefined;

    const feedSkipReason = getArticleSkipReason(publishedAt);
    // Fetch the canonical page once for new, potentially eligible items. RSS length is not a
    // reliable indication of whether the canonical page contains the article body.
    if (
      !titleDuplicate &&
      (!feedSkipReason || feedSkipReason === ArticleSkipReason.MISSING_PUBLICATION_DATE)
    ) {
      try {
        if (hasNonHtmlArticleExtension(url)) {
          this.logger.warn('Canonical RSS article rejected before fetch', {
            url,
            reason: 'non_html_url',
          });
          return false;
        }
        const response = await this.httpService.request<string>({
          method: 'GET',
          url,
          responseType: 'text',
          timeout: ARTICLE_FETCH_TIMEOUT_MS,
          maxResponseBytes: ARTICLE_MAX_RESPONSE_BYTES,
          requireHtmlResponse: true,
          optionalArticleIngest: true,
        });
        if (response.url && hasNonHtmlArticleExtension(response.url)) {
          this.logger.warn('Canonical RSS article rejected after redirect', {
            url,
            finalUrl: response.url,
            reason: 'non_html_redirect',
          });
        } else if (!isHtmlArticleContentType(getContentType(response.headers))) {
          this.logger.warn('Canonical RSS article rejected for non-HTML content type', {
            url,
            contentType: getContentType(response.headers),
          });
        } else {
          const extraction = this.contentExtractionService.extract(response.data, url);
          if (extraction.success && extraction.textContent) {
            rawContent = extraction.content ?? extraction.textContent;
            summaryFromFeed = extraction.textContent.slice(0, 500);
            contentExtractionMethod = toContentExtractionMethod(extraction.method!);
          }
          if (!publishedAt && hasTrustedPublicationDate(extraction)) {
            publishedAt = parsePublicationDate(extraction.publishedAt);
          } else if (!extraction.success || !extraction.textContent) {
            this.logger.info('Canonical RSS article rejected during enrichment', {
              url,
              reason: extraction.reason ?? 'unknown',
            });
          }
        }
      } catch (err) {
        if (isArticleIngestWarningLogged(err)) {
          // HttpService already emitted the single scoped warning.
        } else if (isOptionalArticleIngestStatus(err)) {
          this.logger.warn('Canonical RSS article enrichment unavailable', {
            url,
            status: (err as { status?: number }).status,
          });
        } else {
          this.logger.info('Canonical RSS article enrichment unavailable', {
            url,
            error: (err as Error).message,
          });
        }
      }
    }

    const skipReason = getArticleSkipReason(publishedAt);
    const status = titleDuplicate
      ? ArticleStatus.DUPLICATE
      : skipReason
        ? ArticleStatus.SKIPPED
        : ArticleStatus.NEW;

    const article = await this.articlesService.create({
      sourceId,
      title: item.title.trim(),
      url,
      urlHash,
      titleHash,
      author: (item as any).creator ?? (item as any).author ?? null,
      publishedAt,
      skipReason: titleDuplicate ? null : skipReason,
      summaryFromFeed,
      rawContent,
      status,
      contentExtractionMethod,
    });

    if (status === ArticleStatus.NEW) {
      await this.articlesService.updateStatus(article.id, ArticleStatus.PENDING_ANALYSIS);
      await this.queueService.addAnalyzeArticleJob(article.id);
    }

    return true;
  }
}
