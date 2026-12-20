import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { LoggingService } from '../../common/logging/logging.service';
import { HttpService } from '../../common/http/http.service';
import { normalizeUrl } from '../../common/util/url-normalize.util';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { getArticleSkipReason } from '../../articles/article-date-policy';
import { ArticlesService } from '../../articles/services/articles.service';
import {
  ContentExtractionService,
  hasTrustedPublicationDate,
  ExtractionMethod,
  toContentExtractionMethod,
  toWebExtractionMethod,
} from '../../sources/services/content-extraction.service';
import {
  DiscoveryResult,
  SourceDiscoveryService,
} from '../../sources/services/source-discovery.service';
import { isPlaywrightEnabled } from '../../sources/services/playwright-fetch.service';
import { SourcesService } from '../../sources/services/sources.service';
import { Source } from '../../sources/entities/source.entity';
import { WebSourceConfig } from '../../sources/entities/web-source-config.entity';
import { QueueService } from '../../queue/services/queue.service';
import {
  ARTICLE_FETCH_TIMEOUT_MS,
  ARTICLE_MAX_RESPONSE_BYTES,
  hasNonHtmlArticleExtension,
  getContentType,
  isHtmlArticleContentType,
  getHttpStatus,
  isArticleIngestRejection,
  isArticleIngestWarningLogged,
  isOptionalArticleIngestStatus,
} from '../../common/util/article-ingest.util';

type SourceWithWebConfig = Source & { webConfig?: WebSourceConfig };

const TITLE_DUPLICATE_WINDOW_DAYS = 7;
const SUMMARY_PREVIEW_LENGTH = 500;

/**
 * Fetches and ingests articles for a `Source` of type `web`. Tries the stored
 * discovery recipe first (fast path); on failure, walks the full deterministic
 * fallback chain via `SourceDiscoveryService`. When the chain succeeds with a
 * method different from the stored recipe, the new method is persisted back
 * onto `WebSourceConfig` (self-healing). Total failure is logged and swallowed
 * so slow or failed browser work remains isolated from the primary ingestion worker.
 */
@Injectable()
export class WebSourceFetcherService {
  private readonly logger = new LoggingService(WebSourceFetcherService.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly sourceDiscoveryService: SourceDiscoveryService,
    private readonly contentExtractionService: ContentExtractionService,
    private readonly sourcesService: SourcesService,
    private readonly articlesService: ArticlesService,
    private readonly queueService: QueueService,
  ) {}

  async fetchSource(source: SourceWithWebConfig, attemptId?: string): Promise<number | null> {
    const config = source.webConfig;
    if (!config) {
      this.logger.error('Web source has no WebSourceConfig, skipping', null, {
        sourceId: source.id,
        name: source.name,
      });
      throw new Error('Web source has no WebSourceConfig');
    }

    const { result, usedStoredRecipe } = await this.discover(source, config);

    if (!result.success) {
      if (result.browserFallbackAvailable && isPlaywrightEnabled()) {
        await this.queueService.addBrowserFetchSourceJob(source.id, attemptId);
        this.logger.info(
          'Deterministic discovery exhausted; queued isolated browser fallback fetch',
          { sourceId: source.id, name: source.name },
        );
        return null;
      }

      this.logger.error('Web source discovery failed across the full fallback chain', null, {
        sourceId: source.id,
        name: source.name,
        reason: result.reason,
      });
      throw new Error(result.reason ?? 'Web source discovery failed');
    }

    return this.ingest(source, config, result, usedStoredRecipe);
  }

  // Invoked only by PlaywrightFetchProcessor, once the hourly cycle has already exhausted the
  // deterministic chain and enqueued this source for an out-of-band browser fetch. Reuses the
  // exact same ingestion path (dedup, publish-date priority, self-healing persistence) as
  // `fetchSource` so the two entry points can never drift apart.
  async fetchSourceViaBrowser(source: SourceWithWebConfig): Promise<number> {
    const config = source.webConfig;
    if (!config) {
      this.logger.error('Web source has no WebSourceConfig, skipping browser fallback', null, {
        sourceId: source.id,
        name: source.name,
      });
      throw new Error('Web source has no WebSourceConfig');
    }

    const result = await this.sourceDiscoveryService.discoverViaPlaywright(source.url, config);

    if (!result.success) {
      this.logger.error('Playwright browser fallback failed to discover entry points', null, {
        sourceId: source.id,
        name: source.name,
        reason: result.reason,
      });
      throw new Error(result.reason ?? 'Playwright source discovery failed');
    }

    return this.ingest(source, config, result, false);
  }

  private async discover(
    source: Source,
    config: WebSourceConfig,
  ): Promise<{ result: DiscoveryResult; usedStoredRecipe: boolean }> {
    if (config.preferredDiscoveryMethod) {
      const recipeResult = await this.sourceDiscoveryService.runDiscoveryMethod(
        config.preferredDiscoveryMethod,
        source.url,
        config,
        { browserFallback: 'disabled' },
      );
      if (recipeResult.success) {
        return { result: recipeResult, usedStoredRecipe: true };
      }
    }

    const chainResult = await this.sourceDiscoveryService.discoverEntryPoints(source.url, config, {
      browserFallback: 'disabled',
    });
    return { result: chainResult, usedStoredRecipe: false };
  }

  private async ingest(
    source: Source,
    config: WebSourceConfig,
    result: DiscoveryResult,
    usedStoredRecipe: boolean,
  ): Promise<number> {
    if (!usedStoredRecipe && result.method !== config.preferredDiscoveryMethod) {
      await this.sourcesService.updateWebSourceConfigRecipe(source.id, {
        preferredDiscoveryMethod: result.method,
        articleLinkSelector: result.articleLinkSelector ?? config.articleLinkSelector,
      });
      config.preferredDiscoveryMethod = result.method;
    }

    let newCount = 0;
    const eligibleEntryUrls = result.entryUrls.filter((url) =>
      this.isAllowedArticleUrl(url, source.url, config),
    );
    for (const articleUrl of eligibleEntryUrls) {
      try {
        const created = await this.tryIngestArticle(source, config, articleUrl);
        if (created) newCount++;
      } catch (err) {
        if (isArticleIngestWarningLogged(err)) {
          // HttpService already emitted the single scoped warning.
        } else if (isOptionalArticleIngestStatus(err) || isArticleIngestRejection(err)) {
          this.logger.warn(`Failed to process web article from ${source.name}`, {
            url: articleUrl,
            status: getHttpStatus(err),
          });
        } else {
          this.logger.error(`Failed to process web article from ${source.name}`, err, {
            url: articleUrl,
          });
        }
      }
    }

    await this.sourcesService.updateLastChecked(source.id);
    this.logger.info(`Finished fetching web source ${source.name}`, {
      newCount,
      method: result.method,
    });
    return newCount;
  }

  private isAllowedArticleUrl(url: string, sourceUrl: string, config: WebSourceConfig): boolean {
    let pathname: string;
    try {
      const article = new URL(url);
      const source = new URL(sourceUrl);
      if (!this.isSamePublicationHost(article, source)) {
        return false;
      }
      pathname = article.pathname;
    } catch {
      return false;
    }
    const excluded = config.excludedPathPatterns?.filter(Boolean) ?? [];
    const allowed = config.allowedPathPatterns?.filter(Boolean) ?? [];
    if (excluded.some((pattern) => this.matchesPathPattern(pathname, pattern))) return false;
    return (
      allowed.length === 0 || allowed.some((pattern) => this.matchesPathPattern(pathname, pattern))
    );
  }

  private isSamePublicationHost(article: URL, source: URL): boolean {
    if (article.hostname.toLowerCase() !== source.hostname.toLowerCase()) return false;

    const defaultPort = (protocol: string): string =>
      protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : '';
    const articlePort = article.port || defaultPort(article.protocol);
    const sourcePort = source.port || defaultPort(source.protocol);
    if (article.protocol === source.protocol) return articlePort === sourcePort;

    // A canonical source may be stored as HTTP while the publication upgrades article links to
    // HTTPS. Allow only the standard-port upgrade; never relax the host/port boundary.
    return (
      source.protocol === 'http:' &&
      article.protocol === 'https:' &&
      (articlePort === sourcePort || (sourcePort === '80' && articlePort === '443'))
    );
  }

  private matchesPathPattern(pathname: string, pattern: string): boolean {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`, 'i').test(pathname);
  }

  private async tryIngestArticle(
    source: Source,
    config: WebSourceConfig,
    articleUrl: string,
  ): Promise<boolean> {
    const normalizedUrl = normalizeUrl(articleUrl);
    if (hasNonHtmlArticleExtension(normalizedUrl)) {
      this.logger.warn('Web article rejected before fetch', {
        url: normalizedUrl,
        reason: 'non_html_url',
      });
      return false;
    }
    const urlHash = createHash('sha256').update(normalizedUrl).digest('hex');

    const existing = await this.articlesService.findByUrlHash(urlHash);
    if (existing) return false;

    const response = await this.httpService.request<string>({
      method: 'GET',
      url: normalizedUrl,
      responseType: 'text',
      timeout: ARTICLE_FETCH_TIMEOUT_MS,
      maxResponseBytes: ARTICLE_MAX_RESPONSE_BYTES,
      requireHtmlResponse: true,
      optionalArticleIngest: true,
    });

    if (response.url && hasNonHtmlArticleExtension(response.url)) {
      this.logger.warn('Web article rejected after redirect', {
        url: normalizedUrl,
        finalUrl: response.url,
        reason: 'non_html_redirect',
      });
      return false;
    }
    if (!isHtmlArticleContentType(getContentType(response.headers))) {
      this.logger.warn('Web article rejected for non-HTML content type', {
        url: normalizedUrl,
        contentType: getContentType(response.headers),
      });
      return false;
    }

    const extraction = this.contentExtractionService.extract(
      response.data,
      normalizedUrl,
      config.articleContentSelector,
    );

    if (
      !extraction.success ||
      extraction.isArticle === false ||
      !extraction.title ||
      !extraction.method
    ) {
      this.logger.error('Web article extraction failed across the full ladder, skipping', null, {
        url: normalizedUrl,
        reason: extraction.reason ?? 'unknown',
      });
      return false;
    }

    const title = extraction.title.trim();
    const titleHash = createHash('sha256').update(title).digest('hex');
    const titleDuplicate = await this.articlesService.findByTitleHashInLastDays(
      titleHash,
      TITLE_DUPLICATE_WINDOW_DAYS,
    );
    // Sitemap lastmod describes a page change, not publication. It is never an article
    // publication-date signal; unknown publication dates remain null.
    const publishedAt = hasTrustedPublicationDate(extraction)
      ? this.parseDate(extraction.publishedAt)
      : null;
    const skipReason = getArticleSkipReason(publishedAt);
    const status = titleDuplicate
      ? ArticleStatus.DUPLICATE
      : skipReason
        ? ArticleStatus.SKIPPED
        : ArticleStatus.NEW;

    const article = await this.articlesService.create({
      sourceId: source.id,
      title,
      url: normalizedUrl,
      urlHash,
      titleHash,
      rawContent: extraction.content,
      summaryFromFeed: extraction.textContent?.slice(0, SUMMARY_PREVIEW_LENGTH) ?? null,
      publishedAt,
      skipReason: titleDuplicate ? null : skipReason,
      status,
      contentExtractionMethod: toContentExtractionMethod(extraction.method),
      contentExtractionConfig: { method: extraction.method },
      contentFetchedAt: new Date(),
    });

    await this.persistExtractionMethodIfChanged(source.id, config, extraction.method);

    if (status === ArticleStatus.NEW) {
      await this.articlesService.updateStatus(article.id, ArticleStatus.PENDING_ANALYSIS);
      await this.queueService.addAnalyzeArticleJob(article.id);
    }

    return true;
  }

  private parseDate(value?: string | null): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  private async persistExtractionMethodIfChanged(
    sourceId: string,
    config: WebSourceConfig,
    observedMethod: ExtractionMethod,
  ): Promise<void> {
    const mapped = toWebExtractionMethod(observedMethod);
    if (mapped === config.preferredExtractionMethod) return;

    config.preferredExtractionMethod = mapped;
    await this.sourcesService.updateWebSourceConfigRecipe(sourceId, {
      preferredExtractionMethod: mapped,
    });
  }
}
