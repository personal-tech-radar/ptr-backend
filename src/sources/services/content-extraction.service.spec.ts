/**
 * `jsdom` and `@mozilla/readability` are mocked at the module boundary: jsdom v29's
 * dependency tree is ESM-only several levels deep and is not currently loadable under
 * this project's Jest/ts-jest setup (a pre-existing test-infra gap, unrelated to this
 * feature — the real package works fine at runtime/build, confirmed via plain `node`).
 * These tests verify ContentExtractionService's own ladder/fallback orchestration
 * (JSON-LD -> OpenGraph -> Readability -> configured selector), not Readability's
 * internal parsing fidelity, which is out of scope for a unit test anyway.
 */
jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));

import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import {
  ContentExtractionService,
  hasTrustedPublicationDate,
  toContentExtractionMethod,
  toWebExtractionMethod,
} from './content-extraction.service';
import { WebExtractionMethod } from '../entities/web-source-config.entity';
import { ContentExtractionMethod } from '../../articles/entities/article.entity';

const MockedJSDOM = JSDOM as unknown as jest.Mock;
const MockedReadability = Readability as unknown as jest.Mock;

describe('ContentExtractionService', () => {
  let service: ContentExtractionService;

  beforeEach(() => {
    jest.clearAllMocks();
    MockedJSDOM.mockImplementation(() => ({ window: { document: {} } }));
    service = new ContentExtractionService();
  });

  describe('extract', () => {
    it('preserves trusted metadata provenance when body extraction fails', () => {
      const html = `
        <article itemtype="https://schema.org/Article">
          <meta itemprop="mainEntityOfPage" content="/post">
          <meta itemprop="datePublished" content="2026-06-27T08:30:00Z">
        </article>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(false);
      expect(result.publishedAt).toBe('2026-06-27T08:30:00Z');
      expect(result.publicationDateSource).toBe('microdata');
      expect(hasTrustedPublicationDate(result)).toBe(true);
    });

    it('succeeds via JSON-LD when an Article/BlogPosting node is present', () => {
      const html = `
        <html><head>
        <script type="application/ld+json">
        { "@context": "https://schema.org", "@type": "BlogPosting", "headline": "JSON-LD Title", "articleBody": "The full article body from structured data. This paragraph contains enough substantive context to be treated as article content rather than a metadata description." }
        </script>
        </head><body><p>irrelevant</p></body></html>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(true);
      expect(result.method).toBe('json_ld');
      expect(result.title).toBe('JSON-LD Title');
      expect(result.content).toContain('The full article body from structured data.');
      expect(MockedReadability).not.toHaveBeenCalled();
    });

    it('surfaces the JSON-LD datePublished as publishedAt', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <html><head>
        <script type="application/ld+json">
        { "@context": "https://schema.org", "@type": "Article", "headline": "Dated Title", "url": "https://example.com/post?utm_source=feed#article", "datePublished": "2026-06-20T10:00:00Z" }
        </script>
        </head><body></body></html>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(true);
      expect(result.publishedAt).toBe('2026-06-20T10:00:00Z');
    });

    it('does not trust a related JSON-LD Article node before the canonical article node', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Canonical title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `<script type="application/ld+json">${JSON.stringify({
        '@graph': [
          { '@type': 'Article', headline: 'Related card', datePublished: '2026-11-01T00:00:00Z', url: 'https://example.com/related' },
          { '@type': 'Article', headline: 'Canonical title', datePublished: '2026-12-02T00:00:00Z', url: '/post?utm_source=feed#article' },
        ],
      })}</script>`;
      const result = service.extract(html, 'https://example.com/post?utm_medium=email');
      expect(result.publishedAt).toBe('2026-12-02T00:00:00Z');
    });

    it('preserves semantic query identity while ignoring tracking parameters', () => {
      const html = `<script type="application/ld+json">${JSON.stringify({
        '@graph': [
          { '@type': 'Article', url: '/post?id=1', datePublished: '2026-11-01T00:00:00Z', headline: 'Related' },
          { '@type': 'Article', url: '/post?id=2&utm_source=feed#article', datePublished: '2026-12-02T00:00:00Z', headline: 'Current' },
        ],
      })}</script>`;
      expect(service.extract(html, 'https://example.com/post?id=2&utm_campaign=digest').publishedAt)
        .toBe('2026-12-02T00:00:00Z');
    });

    it('does not trust a singleton JSON-LD Article for a different page', () => {
      const html = `<script type="application/ld+json">${JSON.stringify({
        '@type': 'Article', url: '/related', datePublished: '2026-11-01T00:00:00Z', headline: 'Related',
      })}</script>`;
      expect(service.extract(html, 'https://example.com/post').publishedAt).toBeNull();
    });

    it('does not expose a generic visible date as trusted provenance', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Article', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const result = service.extract('<article><header><time datetime="2026-12-02">December 2</time></header></article>', 'https://example.com/post');
      expect(result.publishedAt).toBe('2026-12-02');
      expect(result.publicationDateTrusted).toBe(false);
    });

    it('does not treat a JSON-LD description as the article body', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <html><head>
        <script type="application/ld+json">
        { "@context": "https://schema.org", "@graph": [ { "@type": "WebPage" }, { "@type": ["Article"], "headline": "Graph Title", "description": "Graph description" } ] }
        </script>
        </head><body></body></html>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(true);
      expect(result.method).toBe('readability');
      expect(result.title).toBe('Readability title');
    });

    it('does not use an OpenGraph description as substantive article content', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <html><head>
        <meta property="og:title" content="OG Fallback Title" />
        <meta property="og:description" content="OG description text" />
        <meta property="og:type" content="article" />
        </head><body><p>short</p></body></html>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(true);
      expect(result.method).toBe('readability');
      expect(result.title).toBe('Readability title');
      expect(result.content).toBe('<p>body</p>');
      expect(MockedReadability).toHaveBeenCalled();
    });

    it('surfaces the OpenGraph article:published_time as publishedAt', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <html><head>
        <meta property="og:title" content="OG Fallback Title" />
        <meta property="article:published_time" content="2026-06-21T08:30:00Z" />
        </head><body><p>short</p></body></html>`;

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(true);
      expect(result.publishedAt).toBe('2026-06-21T08:30:00Z');
    });

    it('surfaces a valid head-level datePublished microdata value as trusted structured metadata', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = '<head><meta itemprop="datePublished" content="2026-06-22T08:30:00Z"></head>';

      const result = service.extract(html, 'https://example.com/post');

      expect(result.publishedAt).toBe('2026-06-22T08:30:00Z');
      expect(result.publicationDateSource).toBe('microdata');
      expect(result.publicationDateTrusted).toBeUndefined();
    });

    it('accepts primary article microdata outside head without accepting related cards', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Readability title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <aside><article itemtype="https://schema.org/Article">
          <meta itemprop="mainEntityOfPage" content="/other">
          <meta itemprop="datePublished" content="2026-01-01T00:00:00Z">
        </article></aside>
        <article itemtype="https://schema.org/Article">
          <meta itemprop="mainEntityOfPage" content="/post">
          <meta itemprop="datePublished" content="2026-06-23T08:30:00Z">
        </article>
        <aside><article itemtype="https://schema.org/Article">
          <meta itemprop="datePublished" content="2026-01-01T00:00:00Z">
        </article></aside>`;

      expect(service.extract(html, 'https://example.com/post').publishedAt).toBe('2026-06-23T08:30:00Z');
    });

    it('ignores invalid and related-card-only microdata dates', () => {
      const invalid = '<article itemtype="https://schema.org/Article"><meta itemprop="mainEntityOfPage" content="/post"><meta itemprop="datePublished" content="not-a-date"></article>';
      expect(service.extract(invalid, 'https://example.com/post').publishedAt).toBeNull();

      const related = '<aside><article itemtype="https://schema.org/Article"><meta itemprop="datePublished" content="2026-01-01"></article></aside>';
      expect(service.extract(related, 'https://example.com/post').publishedAt).toBeNull();
    });

    it('preserves valid JSON-LD and OpenGraph precedence over microdata', () => {
      const html = `
        <head>
          <meta property="article:published_time" content="2026-06-24T08:30:00Z">
          <meta itemprop="datePublished" content="2026-06-25T08:30:00Z">
        </head>
        <article itemtype="https://schema.org/Article">
          <meta itemprop="mainEntityOfPage" content="/post">
          <meta itemprop="datePublished" content="2026-06-26T08:30:00Z">
        </article>`;

      expect(service.extract(html, 'https://example.com/post').publishedAt).toBe('2026-06-24T08:30:00Z');
    });

    it('ignores a related-article time before the publication time in the article header', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Article title', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <aside><time datetime="2026-11-16">Related article</time></aside>
        <article><header><h1>Article title</h1><time datetime="2026-12-02">December 2, 2026</time></header></article>`;
      expect(service.extract(html, 'https://example.com/article').publishedAt).toBe('2026-12-02');
    });

    it('uses the narrowly scoped Node.js weekly-update frontmatter date', () => {
      const html = `
        <aside><time datetime="2026-12-07">Related article</time></aside>
        <script>self.__NEXT_DATA__ = {\\"frontmatter\\":{"date\\":\\"2015-04-10T12:00:00.000Z\\",\\"category\\":\\"weekly\\"}}</script>`;
      const result = service.extract(html, 'https://nodejs.org/en/blog/weekly-updates/weekly-update2015-04-10');
      expect(result.publishedAt).toBe('2015-04-10T12:00:00.000Z');
      expect(result.publicationDateSource).toBe('frontmatter');
      expect(result.publicationDateTrusted).toBe(true);
    });

    it('rejects Node weekly frontmatter whose date does not match the article slug', () => {
      const html = `<script>self.__NEXT_DATA__ = {\\"frontmatter\\":{"date\\":\\"2015-04-11T12:00:00.000Z\\"}}</script>`;
      expect(service.extract(html, 'https://nodejs.org/en/blog/weekly-updates/weekly-update2015-04-10').publishedAt).toBeNull();
    });

    it('does not classify a product landing page with only OpenGraph marketing metadata as an article', () => {
      MockedReadability.mockImplementation(() => ({ parse: () => null }));

      const html = `
        <html><head>
        <meta property="og:title" content="The Self-Hosted PaaS Built for Developers" />
        <meta property="og:description" content="Deploy apps on your own infrastructure." />
        <meta property="og:type" content="website" />
        </head><body><h1>The Self-Hosted PaaS Built for Developers</h1></body></html>`;

      const result = service.extract(html, 'https://dokploy.com/self-hosted-paas');

      expect(result.success).toBe(false);
      expect(result.isArticle).toBe(false);
      expect(result.method).toBeNull();
      expect(result.reason).toContain('No article signal');
    });

    it('uses OpenGraph article type as an article signal when the page has no article element', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'OpenAI article', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));

      const html = `
        <html><head><meta property="og:type" content="article" /></head>
        <body><div>article body</div></body></html>`;

      const result = service.extract(html, 'https://openai.com/index/example-article/');

      expect(result.success).toBe(true);
      expect(result.method).toBe('readability');
    });

    it('rejects legal and policy pages before structured metadata can classify them as articles', () => {
      const html = `
        <script type="application/ld+json">
          { "@type": "Article", "headline": "Privacy", "articleBody": "A substantive legal page body that must not enter the publication corpus." }
        </script>`;

      const result = service.extract(html, 'https://example.com/legal/privacy-policy');

      expect(result.success).toBe(false);
      expect(result.reason).toBe('Rejected disallowed legal/policy URL path');
    });

    it('reads a source article date from a main time element without using sitemap or crawl time', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Crunchy article', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `
        <article class="blog-article"><header><time datetime="2026-08-01">Related first</time></header>
          <div class="hidden lg:block"><div><p class="font-mono"><time datetime="Wed Sep 02 2026 13:00:00 GMT-0400 (Eastern Daylight Time)">Sep 2, 2026</time></p></div></div>
        </article>`;

      const result = service.extract(html, 'https://www.crunchydata.com/blog/example');
      expect(result.method).toBe('readability');
      expect(result.publishedAt).toBe(
        'Wed Sep 02 2026 13:00:00 GMT-0400 (Eastern Daylight Time)',
      );
    });

    it('trusts only the OpenAI article header date, not a related-card date', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'OpenAI article', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const html = `<main><article><header><time datetime="2026-10-08T16:00:00Z">Related header</time></header>
        <div data-section-header="true"><a href="/index/oracle/">Oracle</a></div>
        <div data-article-hero-copy-region="meta">October 9, 2026</div>
        <h1>OpenAI article</h1></article></main>`;
      const result = service.extract(html, 'https://openai.com/index/example-article/');
      expect(result.publishedAt).toBe('October 9, 2026');
      expect(result.publicationDateSource).toBe('visible');
      expect(result.publicationDateTrusted).toBe(true);
    });

    it('does not trust source selectors on spoofed hosts', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Spoofed article', content: '<p>body</p>', textContent: 'Substantive body' }),
      }));
      const openAi = service.extract(
        '<main><article><div data-article-hero-copy-region="meta">October 9, 2026</div></article></main>',
        'https://openai.com.evil.example/index/article',
      );
      const crunchy = service.extract(
        '<article class="blog-article"><div><time datetime="2026-09-17">Sep 17</time></div></article>',
        'https://evilcrunchydata.com/blog/article',
      );

      expect(openAi.publicationDateTrusted).not.toBe(true);
      expect(crunchy.publicationDateTrusted).not.toBe(true);
    });

    it('falls back to Readability+JSDOM when there is no JSON-LD or OpenGraph', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({
          title: 'Readability Title',
          content: '<p>Full HTML content</p>',
          textContent: 'Full text content extracted by Readability.',
        }),
      }));

      const html = '<html><head></head><body><p>some content the mock ignores</p></body></html>';
      const result = service.extract(html, 'https://example.com/article');

      expect(result.success).toBe(true);
      expect(result.method).toBe('readability');
      expect(result.title).toBe('Readability Title');
      expect(result.textContent).toBe('Full text content extracted by Readability.');
      expect(MockedJSDOM).toHaveBeenCalledWith(html, { url: 'https://example.com/article' });
    });

    it('runs Readability for an advisory URL without URL or metadata article signals', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({
          title: 'Advisory title',
          content: '<p>Advisory body</p>',
          textContent: 'Advisory body extracted from the page.',
        }),
      }));

      const html = '<html><head><title>Advisory title</title></head><body><div>body</div></body></html>';
      const result = service.extract(html, 'https://example.com/security/advisories/GHSA-example');

      expect(result.success).toBe(true);
      expect(result.method).toBe('readability');
      expect(result.textContent).toBe('Advisory body extracted from the page.');
      expect(MockedReadability).toHaveBeenCalled();
    });

    it('prefers generic primary content when Readability returns a shorter page primer', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({
          title: 'Generic primer',
          content: '<p>Primer</p>',
          textContent: 'Generic primer text that is otherwise substantive and misleading.',
        }),
      }));

      const html = `<main><header><h1>Cross-site Scripting Affecting @angular/core</h1>
        <aside>Severity moderate and affected versions metadata.</aside></header>
        <p>Affected versions are vulnerable to XSS.</p>
        <p>Upgrade @angular/core to version 20.3.28 or higher.</p>
        <p>${'Detailed primary vulnerability explanation. '.repeat(20)}</p></main>`;
      const result = service.extract(html, 'https://example.com/vuln/SNYK-example');

      expect(result.success).toBe(true);
      expect(result.title).toBe('Cross-site Scripting Affecting @angular/core');
      expect(result.textContent).toContain('@angular/core');
      expect(result.textContent).toContain('20.3.28');
      expect(result.textContent).toContain('Severity moderate');
      expect(result.textContent).not.toBe('Generic primer text that is otherwise substantive and misleading.');
    });

    it('extracts an explicitly labelled published date without using disclosed or updated dates', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Primary', content: '<p>body</p>', textContent: 'A substantive body with enough words to pass.' }),
      }));
      const html = `<main><h1>Primary</h1><p>${'body '.repeat(30)}</p>
        <ul><li><span>published</span><strong>14 Sept 2026</strong></li>
        <li><span>disclosed</span><strong>10 Sept 2026</strong></li></ul></main>`;

      const result = service.extract(html, 'https://example.com/vuln/primary');

      expect(result.publishedAt).toBe('14 Sept 2026');
      expect(result.publicationDateSource).toBe('visible');
      expect(result.publicationDateTrusted).toBe(true);
    });

    it('keeps publication date selection inside primary content', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Primary', content: '<p>body</p>', textContent: 'A substantive body with enough words to pass.' }),
      }));
      const html = `<main><h1>Primary</h1><p>${'body '.repeat(30)}</p>
        <ul><li><span>published</span><strong>14 Sept 2026</strong></li>
        <li><span>disclosed</span><strong>10 Sept 2026</strong></li>
        <li><span>updated</span><strong>15 Sept 2026</strong></li></ul></main>
        <aside><ul><li><span>published</span><strong>2099-01-01</strong></li></ul></aside>
        <footer><ul><li><span>published</span><strong>2098-01-01</strong></li></ul></footer>`;

      const result = service.extract(html, 'https://example.com/vuln/primary');

      expect(result.publishedAt).toBe('14 Sept 2026');
      expect(result.publicationDateTrusted).toBe(true);
    });

    it('does not trust a published date from footer or related markup without a primary date', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => ({ title: 'Primary', content: '<p>body</p>', textContent: 'A substantive body with enough words to pass.' }),
      }));
      const html = `<main><h1>Primary</h1><p>${'body '.repeat(30)}</p></main>
        <aside><ul><li><span>published</span><strong>2099-01-01</strong></li></ul></aside>
        <footer><ul><li><span>published</span><time datetime="2098-01-01">2098-01-01</time></li></ul></footer>`;

      const result = service.extract(html, 'https://example.com/vuln/primary');

      expect(result.publishedAt).toBeNull();
      expect(result.publicationDateSource).toBeNull();
      expect(result.publicationDateTrusted).not.toBe(true);
    });

    it('does not produce a body for empty markup', () => {
      MockedReadability.mockImplementation(() => ({ parse: () => null }));

      const result = service.extract('', 'https://example.com/security/advisories/GHSA-empty');

      expect(result.success).toBe(false);
      expect(result.textContent).toBeNull();
      expect(result.content).toBeNull();
    });

    it('falls back to the configured CSS selector when Readability produces no usable content', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => null,
      }));

      const html = `
        <html><head><title>Selector Title</title></head>
        <body><div class="body-copy">Just a short snippet extracted via selector.</div></body></html>`;

      const result = service.extract(html, 'https://example.com/post', '.body-copy');

      expect(result.success).toBe(true);
      expect(result.method).toBe('cheerio_selector');
      expect(result.title).toBe('Selector Title');
      expect(result.textContent).toBe('Just a short snippet extracted via selector.');
    });

    it('reports failure when no method in the ladder produces usable content', () => {
      MockedReadability.mockImplementation(() => ({
        parse: () => null,
      }));

      const html = '<html><head></head><body><div>nothing useful here</div></body></html>';

      const result = service.extract(html, 'https://example.com/post');

      expect(result.success).toBe(false);
      expect(result.method).toBeNull();
      expect(result.title).toBeNull();
    });

    it('does not throw when Readability itself throws, and continues down the ladder', () => {
      MockedReadability.mockImplementation(() => {
        throw new Error('boom');
      });

      const html = `
        <html><head><title>Selector Title</title></head>
        <body><div class="body-copy">Snippet.</div></body></html>`;

      const result = service.extract(html, 'https://example.com/post', '.body-copy');

      expect(result.success).toBe(true);
      expect(result.method).toBe('cheerio_selector');
    });
  });

  describe('method mapping for recipe persistence', () => {
    it('maps readability to the READABILITY enum value', () => {
      expect(toWebExtractionMethod('readability')).toBe(WebExtractionMethod.READABILITY);
      expect(toContentExtractionMethod('readability')).toBe(ContentExtractionMethod.READABILITY);
    });

    it.each(['json_ld', 'opengraph', 'cheerio_selector'] as const)(
      'maps %s to the CHEERIO_SELECTOR enum value',
      (method) => {
        expect(toWebExtractionMethod(method)).toBe(WebExtractionMethod.CHEERIO_SELECTOR);
        expect(toContentExtractionMethod(method)).toBe(ContentExtractionMethod.CHEERIO_SELECTOR);
      },
    );
  });
});
