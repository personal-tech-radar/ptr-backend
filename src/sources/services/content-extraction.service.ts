import { Injectable } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { LoggingService } from '../../common/logging/logging.service';
import { WebExtractionMethod } from '../entities/web-source-config.entity';
import { ContentExtractionMethod } from '../../articles/entities/article.entity';
import { isDisallowedSourcePath } from './source-url-policy.util';

export type ExtractionMethod = 'json_ld' | 'opengraph' | 'readability' | 'cheerio_selector';

/**
 * The persisted enums (`WebExtractionMethod`/`ContentExtractionMethod`) only distinguish
 * `readability` from `cheerio_selector` — there is no dedicated slot for JSON-LD or
 * OpenGraph. Both are structured/deterministic (non-heuristic) lookups, so they are
 * recorded under `cheerio_selector` for recipe-persistence purposes; the finer-grained
 * `ExtractionMethod` is still available in the in-memory `ExtractionResult` for logging.
 */
export function toWebExtractionMethod(method: ExtractionMethod): WebExtractionMethod {
  return method === 'readability'
    ? WebExtractionMethod.READABILITY
    : WebExtractionMethod.CHEERIO_SELECTOR;
}

export function toContentExtractionMethod(method: ExtractionMethod): ContentExtractionMethod {
  return method === 'readability'
    ? ContentExtractionMethod.READABILITY
    : ContentExtractionMethod.CHEERIO_SELECTOR;
}

export interface ExtractionResult {
  success: boolean;
  /** True only when the page exposes a publication/information-page signal. */
  isArticle: boolean;
  method: ExtractionMethod | null;
  title: string | null;
  content: string | null;
  textContent: string | null;
  // Raw date string as found in structured/meta data (JSON-LD `datePublished`/`dateCreated`,
  // or OpenGraph `article:published_time`); undefined/null when the method has no date signal.
  // Left unparsed here — the caller decides how to parse and what to fall back to.
  publishedAt?: string | null;
  /** Provenance of publishedAt; body extraction method is not date provenance. */
  publicationDateSource?: 'json_ld' | 'opengraph' | 'frontmatter' | 'visible' | null;
  /** Only true for the source-scoped primary article date. */
  publicationDateTrusted?: boolean;
  reason?: string;
}

export function hasTrustedPublicationDate(result: Pick<ExtractionResult, 'publicationDateSource' | 'publicationDateTrusted'>): boolean {
  return result.publicationDateSource === 'json_ld' ||
    result.publicationDateSource === 'opengraph' ||
    ((result.publicationDateSource === 'visible' || result.publicationDateSource === 'frontmatter') && result.publicationDateTrusted === true);
}

const ARTICLE_JSON_LD_TYPES = new Set(['article', 'blogposting', 'newsarticle', 'techarticle']);

function isHostnameOrSubdomain(hostname: string, domain: string): boolean {
  const normalizedHostname = hostname.toLowerCase().replace(/\.$/, '');
  return normalizedHostname === domain || normalizedHostname.endsWith(`.${domain}`);
}

/**
 * Publication metadata and substantive body extraction are deliberately separate. A page's
 * JSON-LD/OG description is useful metadata, but is not an article body and must not short-circuit
 * Readability or the configured selector.
 */
@Injectable()
export class ContentExtractionService {
  private readonly logger = new LoggingService(ContentExtractionService.name);

  extract(html: string, url: string, articleContentSelector?: string | null): ExtractionResult {
    if (isDisallowedSourcePath(url)) {
      return {
        success: false,
        isArticle: false,
        method: null,
        title: null,
        content: null,
        textContent: null,
        publishedAt: null,
        publicationDateSource: null,
        reason: 'Rejected disallowed legal/policy URL path',
      };
    }

    const metadata = this.extractMetadata(html, url);

    const viaJsonLd = this.extractViaJsonLdBody(html, metadata, url);
    if (viaJsonLd.success) return viaJsonLd;

    const viaReadability = this.extractViaReadability(html, url);
    if (viaReadability.success) return {
      ...viaReadability,
      publishedAt: metadata.publishedAt,
      publicationDateSource: metadata.publicationDateSource,
      publicationDateTrusted: metadata.publicationDateTrusted,
    };

    if (articleContentSelector) {
      const viaSelector = this.extractViaSelector(html, articleContentSelector);
      if (viaSelector.success) return {
        ...viaSelector,
        publishedAt: metadata.publishedAt,
        publicationDateSource: metadata.publicationDateSource,
        publicationDateTrusted: metadata.publicationDateTrusted,
      };
    }

    return {
      success: false,
      isArticle: false,
      method: null,
      title: null,
      content: null,
      textContent: null,
      publishedAt: metadata.publishedAt,
      reason: 'No article signal or extraction method produced usable content',
    };
  }

  private extractMetadata(html: string, url: string): {
    publishedAt: string | null;
    publicationDateSource: ExtractionResult['publicationDateSource'];
    publicationDateTrusted?: boolean;
  } {
    let publishedAt: string | null = null;
    try {
      const $ = cheerio.load(html);
      const scripts = $('script[type="application/ld+json"]').toArray();

      for (const script of scripts) {
        const raw = $(script).contents().text();
        if (!raw?.trim()) continue;

        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }

        const article = this.findCanonicalArticleNode(parsed, url);
        if (article) {
          publishedAt = this.asString(article.datePublished);
          if (publishedAt) return { publishedAt, publicationDateSource: 'json_ld' };
        }
      }
    } catch (err) {
      this.logger.error('JSON-LD extraction failed', err);
    }

    try {
      const $ = cheerio.load(html);
      const openGraphDate = $('meta[property="article:published_time"]').attr('content')?.trim();
      if (openGraphDate) return { publishedAt: openGraphDate, publicationDateSource: 'opengraph' };

      const nodeFrontmatterDate = this.extractNodeFrontmatterDate(html, url);
      if (nodeFrontmatterDate) return {
        publishedAt: nodeFrontmatterDate,
        publicationDateSource: 'frontmatter',
        publicationDateTrusted: true,
      };

      const visibleDate = this.extractVisiblePublicationDate($, url);
      if (visibleDate) return {
        publishedAt: visibleDate.value,
        publicationDateSource: 'visible',
        publicationDateTrusted: visibleDate.trusted,
      };
    } catch (err) {
      this.logger.error('Publication metadata extraction failed', err);
    }

    return { publishedAt, publicationDateSource: null };
  }

  private extractNodeFrontmatterDate(html: string, url: string): string | null {
    try {
      const parsedUrl = new URL(url);
      const slugMatch = /\/weekly-updates\/weekly-update-?(\d{4}-\d{2}-\d{2})\/?$/i.exec(parsedUrl.pathname);
      if (!(parsedUrl.hostname === 'nodejs.org' || parsedUrl.hostname.endsWith('.nodejs.org')) || !slugMatch) {
        return null;
      }
      // Next's serialized payload is escaped in some responses. Normalize only the
      // quoting escapes, then require the frontmatter date to agree with the URL slug.
      const normalizedHtml = html.replace(/\\["']/g, (match) => match.slice(1));
      const match = /["']frontmatter["']\s*:\s*\{[\s\S]{0,2000}?["']date["']\s*:\s*["']([^"']+)["']/i.exec(normalizedHtml);
      const value = match?.[1]?.trim();
      if (!value) return null;
      const date = new Date(value);
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== slugMatch[1]) {
        return null;
      }
      return value;
    } catch {
      return null;
    }
  }

  private extractViaJsonLdBody(
    html: string,
    metadata: { publishedAt: string | null; publicationDateSource: ExtractionResult['publicationDateSource'] },
    url: string,
  ): ExtractionResult {
    try {
      const $ = cheerio.load(html);
      for (const script of $('script[type="application/ld+json"]').toArray()) {
        const raw = $(script).contents().text();
        if (!raw?.trim()) continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        const article = this.findArticleNodeForBody(parsed, url);
        const title = article
          ? this.asString(article.headline) ?? this.asString(article.name)
          : null;
        const content = article ? this.asString(article.articleBody) : null;
        if (title && content && this.isSubstantive(content)) {
          return {
            success: true,
            isArticle: true,
            method: 'json_ld',
            title,
            content,
            textContent: this.toPlainText(content),
            publishedAt: metadata.publishedAt,
            publicationDateSource: metadata.publicationDateSource,
          };
        }
      }
    } catch (err) {
      this.logger.error('JSON-LD body extraction failed', err);
    }
    return this.empty('json_ld', metadata.publishedAt, metadata.publicationDateSource);
  }

  private findArticleNode(node: unknown, depth = 0): Record<string, unknown> | null {
    if (!node || depth > 4) return null;

    if (Array.isArray(node)) {
      for (const item of node) {
        const found = this.findArticleNode(item, depth + 1);
        if (found) return found;
      }
      return null;
    }

    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      const type = obj['@type'];
      const types = Array.isArray(type) ? type : [type];
      if (types.some((t) => typeof t === 'string' && ARTICLE_JSON_LD_TYPES.has(t.toLowerCase()))) {
        return obj;
      }
      if (Array.isArray(obj['@graph'])) {
        const found = this.findArticleNode(obj['@graph'], depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  private findCanonicalArticleNode(node: unknown, pageUrl: string): Record<string, unknown> | null {
    const nodes = this.findArticleNodes(node);
    const normalizedPageUrl = this.normalizeCanonicalUrl(pageUrl);
    const canonical = nodes.find((candidate) => {
      const refs = [candidate.url, candidate['@id'], candidate.mainEntityOfPage].flatMap((value) => {
        if (typeof value === 'string') return [value];
        if (value && typeof value === 'object') {
          const object = value as Record<string, unknown>;
          return [object.url, object['@id']].filter((item): item is string => typeof item === 'string');
        }
        return [];
      });
      return refs.some((ref) => this.normalizeCanonicalUrl(ref, pageUrl) === normalizedPageUrl);
    });
    if (canonical) return canonical;
    return null;
  }

  private findArticleNodeForBody(node: unknown, pageUrl: string): Record<string, unknown> | null {
    return this.findCanonicalArticleNode(node, pageUrl) ??
      this.findArticleNodes(node).find((candidate) =>
        typeof candidate.articleBody === 'string' && this.isSubstantive(candidate.articleBody),
      ) ?? null;
  }

  private findArticleNodes(node: unknown, depth = 0): Record<string, unknown>[] {
    if (!node || depth > 4) return [];
    if (Array.isArray(node)) return node.flatMap((item) => this.findArticleNodes(item, depth + 1));
    if (typeof node !== 'object') return [];
    const object = node as Record<string, unknown>;
    const type = object['@type'];
    const types = Array.isArray(type) ? type : [type];
    const current = types.some((item) => typeof item === 'string' && ARTICLE_JSON_LD_TYPES.has(item.toLowerCase()))
      ? [object]
      : [];
    return current.concat(this.findArticleNodes(object['@graph'], depth + 1));
  }

  private normalizeCanonicalUrl(value: string, baseUrl?: string): string {
    try {
      const parsed = new URL(value, baseUrl);
      parsed.hash = '';
      for (const key of [...parsed.searchParams.keys()]) {
        const lower = key.toLowerCase();
        if (lower.startsWith('utm_') || ['gclid', 'dclid', 'fbclid', 'msclkid', 'mc_cid', 'mc_eid', '_ga', '_gl'].includes(lower)) {
          parsed.searchParams.delete(key);
        }
      }
      parsed.searchParams.sort();
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      return parsed.toString();
    } catch {
      return value.replace(/#.*$/, '').replace(/\/+$/, '');
    }
  }

  private extractViaReadability(html: string, url: string): ExtractionResult {
    try {
      if (!this.hasArticleSignals(html, url)) return this.empty('readability');

      const dom = new JSDOM(html, { url });
      const parsed = new Readability(dom.window.document).parse();

      if (parsed?.title && (parsed.textContent?.trim().length ?? 0) > 0) {
        return {
          success: true,
          isArticle: true,
          method: 'readability',
          title: parsed.title,
          content: parsed.content ?? null,
          textContent: parsed.textContent ?? null,
        };
      }
    } catch (err) {
      this.logger.error('Readability extraction failed', err, { url });
    }

    return this.empty('readability');
  }

  private extractViaSelector(html: string, selector: string): ExtractionResult {
    try {
      const $ = cheerio.load(html);
      const node = $(selector).first();
      const textContent = node.text().trim();
      const title = $('title').first().text().trim() || $('h1').first().text().trim();

      if (title && textContent) {
        return {
          success: true,
          isArticle: true,
          method: 'cheerio_selector',
          title,
          content: node.html(),
          textContent,
        };
      }
    } catch (err) {
      this.logger.error('Configured-selector extraction failed', err, { selector });
    }

    return this.empty('cheerio_selector');
  }

  private asString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  }

  private empty(method: ExtractionMethod, publishedAt: string | null = null, publicationDateSource: ExtractionResult['publicationDateSource'] = null): ExtractionResult {
    return {
      success: false,
      isArticle: false,
      method,
      title: null,
      content: null,
      textContent: null,
      publishedAt,
      publicationDateSource,
    };
  }

  private isSubstantive(value: string): boolean {
    // JSON-LD articleBody is already an explicit body signal; keep the threshold low enough for
    // short but real notes while still excluding one-line metadata descriptions.
    return this.toPlainText(value).length >= 80;
  }

  private toPlainText(value: string): string {
    return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  private extractVisiblePublicationDate($: cheerio.CheerioAPI, url: string): { value: string; trusted: boolean } | null {
    const selectors: Array<{ selector: string; trusted: boolean }> = [];
    try {
      const hostname = new URL(url).hostname;
      if (isHostnameOrSubdomain(hostname, 'openai.com')) {
        // OpenAI article pages put the primary date in the article header. Do not
        // trust dates from related-card/listing markup elsewhere on the page.
        selectors.push(
          { selector: 'main > article [data-article-hero-copy-region="meta"]', trusted: true },
          { selector: 'main > article [data-article-hero-copy-region="meta"] [itemprop="datePublished"]', trusted: true },
        );
      }
    } catch {
      // URL policy validation already handles malformed URLs; no source-specific fallback here.
    }
    selectors.push(...[
      'article header time[datetime]',
      'article header [itemprop="datePublished"]',
      'main > header time[datetime]',
      'main > header [itemprop="datePublished"]',
      'article .article-header time[datetime]',
      'article .post-header time[datetime]',
      '[data-testid*="publish"] time[datetime]',
      '[data-testid*="publication"] time[datetime]',
    ].map((selector) => ({ selector, trusted: false })));
    try {
      if (isHostnameOrSubdomain(new URL(url).hostname, 'crunchydata.com')) {
        selectors.unshift(
          { selector: 'article.blog-article > div[class~="hidden"][class~="lg:block"] p.font-mono time[datetime]', trusted: true },
          { selector: 'article.blog-article > div[class~="hidden"][class~="lg:block"] p.font-mono [itemprop="datePublished"]', trusted: true },
        );
      }
    } catch {
      // URL policy validation already handles malformed URLs; no source-specific fallback here.
    }
    for (const { selector, trusted } of selectors) {
      const element = $(selector).first();
      const value = element.attr('datetime') ?? element.attr('content') ?? element.text().trim();
      if (value && !Number.isNaN(Date.parse(value))) {
        return { value, trusted };
      }
    }
    return null;
  }

  private hasArticleSignals(html: string, url: string): boolean {
    const $ = cheerio.load(html);
    if ($('article').length > 0) return true;
    if ($('meta[property="og:type"]').attr('content')?.trim().toLowerCase() === 'article') {
      return true;
    }
    if (
      $(
        'time[datetime], meta[property="article:published_time"], meta[name="date"], meta[name="pubdate"], meta[itemprop="datePublished"]',
      ).length > 0
    ) {
      return true;
    }

    try {
      const path = new URL(url).pathname.toLowerCase();
      return /\/(blog|blogs|news|article|articles|post|posts|insight|insights|journal|story|stories|learn|guide|guides|docs|documentation|release|releases|changelog)(\/|$)/.test(
        path,
      );
    } catch {
      return false;
    }
  }
}
