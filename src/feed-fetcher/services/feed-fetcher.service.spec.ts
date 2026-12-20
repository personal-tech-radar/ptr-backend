/**
 * WebSourceFetcherService is mocked at the module boundary purely to avoid its
 * transitive `jsdom` import (see the note in content-extraction.service.spec.ts) —
 * this test is about FeedFetcherService's own branching/regression behavior, not
 * WebSourceFetcherService's internals, which are covered in its own spec.
 */
jest.mock('./web-source-fetcher.service', () => ({ WebSourceFetcherService: jest.fn() }));

const mockParseURL = jest.fn();
jest.mock('rss-parser', () => jest.fn().mockImplementation(() => ({ parseURL: mockParseURL })));

import { FeedFetcherService } from './feed-fetcher.service';
import { NotFoundException } from '@nestjs/common';
import { ArticleSkipReason, ArticleStatus } from '../../articles/entities/article.entity';
import { SourceType } from '../../sources/entities/source.entity';

const buildRssSource = () => ({
  id: 'src-rss',
  name: 'RSS Blog',
  url: 'https://example.com/feed.xml',
  type: SourceType.RSS,
  enabled: true,
});

const buildWebSource = () => ({
  id: 'src-web',
  name: 'Web Blog',
  url: 'https://example.com',
  type: SourceType.WEB,
  enabled: true,
  webConfig: { id: 'cfg-1' },
});

describe('FeedFetcherService', () => {
  let service: FeedFetcherService;

  const mockSourcesService = {
    findOne: jest.fn(),
    updateLastChecked: jest.fn(),
    beginIngestionAttempt: jest.fn().mockResolvedValue({ id: 'attempt' }),
    recordIngestionSuccess: jest.fn(),
    recordIngestionFailure: jest.fn(),
  };
  const mockArticlesService = {
    findByUrlHash: jest.fn(),
    findByTitleHashInLastDays: jest.fn(),
    create: jest.fn(),
    updateStatus: jest.fn(),
  };
  const mockQueueService = { addAnalyzeArticleJob: jest.fn() };
  const mockWebSourceFetcherService = { fetchSource: jest.fn() };
  const mockHttpService = { request: jest.fn() };
  const mockContentExtractionService = { extract: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    mockArticlesService.create.mockResolvedValue({ id: 'article-1' });

    service = new FeedFetcherService(
      mockSourcesService as any,
      mockArticlesService as any,
      mockQueueService as any,
      mockWebSourceFetcherService as any,
      { increment: jest.fn() } as any,
      mockHttpService as any,
      mockContentExtractionService as any,
    );
  });

  describe('non-WEB source types (regression: rss-parser path must stay byte-for-byte unchanged)', () => {
    it('returns an explicit source_missing skip without starting an attempt or parsing HTTP', async () => {
      mockSourcesService.findOne.mockRejectedValue(new NotFoundException('missing'));

      await expect(service.fetchSource('missing-source')).resolves.toEqual({
        outcome: 'skipped',
        reason: 'source_missing',
        sourceId: 'missing-source',
      });
      expect(mockSourcesService.beginIngestionAttempt).not.toHaveBeenCalled();
      expect(mockParseURL).not.toHaveBeenCalled();
      expect(mockHttpService.request).not.toHaveBeenCalled();
    });

    it('parses the feed, saves new articles, and queues fresh ones for analysis', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [
          {
            title: ' A Fresh Post ',
            link: 'https://example.com/fresh-post',
            isoDate: new Date().toISOString(),
            contentSnippet: 'summary',
            content: 'full content',
          },
        ],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);

      await service.fetchSource(source.id);

      expect(mockArticlesService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: source.id,
          title: 'A Fresh Post',
          url: 'https://example.com/fresh-post',
          status: ArticleStatus.NEW,
        }),
      );
      expect(mockArticlesService.updateStatus).toHaveBeenCalledWith(
        'article-1',
        ArticleStatus.PENDING_ANALYSIS,
      );
      expect(mockQueueService.addAnalyzeArticleJob).toHaveBeenCalledWith('article-1');
      expect(mockSourcesService.updateLastChecked).toHaveBeenCalledWith(source.id);
      expect(mockWebSourceFetcherService.fetchSource).not.toHaveBeenCalled();
    });

    it('saves a title-duplicate item without queuing it for analysis', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [
          { title: 'Dup', link: 'https://example.com/dup', isoDate: new Date().toISOString() },
        ],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue({ id: 'earlier' });

      await service.fetchSource(source.id);

      expect(mockArticlesService.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: ArticleStatus.DUPLICATE }),
      );
      expect(mockArticlesService.updateStatus).not.toHaveBeenCalled();
      expect(mockQueueService.addAnalyzeArticleJob).not.toHaveBeenCalled();
    });

    it('saves an item older than the 168h analysis window without queuing it', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      const oldDate = new Date(Date.now() - 169 * 60 * 60 * 1000).toISOString();
      mockParseURL.mockResolvedValue({
        items: [{ title: 'Old post', link: 'https://example.com/old', isoDate: oldDate }],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);

      await service.fetchSource(source.id);

      expect(mockArticlesService.create).toHaveBeenCalledWith(expect.objectContaining({
        status: ArticleStatus.SKIPPED,
        skipReason: ArticleSkipReason.PUBLICATION_DATE_TOO_OLD,
      }));
      expect(mockArticlesService.updateStatus).not.toHaveBeenCalled();
      expect(mockQueueService.addAnalyzeArticleJob).not.toHaveBeenCalled();
    });

    it('fetches canonical content for a new eligible item even when RSS already has a long body', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [{
          title: 'Full RSS body',
          link: 'https://example.com/full-rss',
          isoDate: new Date().toISOString(),
          content: 'RSS body that is already longer than the old threshold.'.repeat(20),
        }],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);
      mockHttpService.request.mockResolvedValue({ data: '<html>canonical</html>' });
      mockContentExtractionService.extract.mockReturnValue({
        success: true,
        method: 'readability',
        content: '<p>canonical full body</p>',
        textContent: 'canonical full body',
      });

      await service.fetchSource(source.id);

      expect(mockHttpService.request).toHaveBeenCalledWith(expect.objectContaining({
        method: 'GET',
        url: 'https://example.com/full-rss',
      }));
      expect(mockArticlesService.create).toHaveBeenCalledWith(expect.objectContaining({
        rawContent: '<p>canonical full body</p>',
        contentExtractionMethod: 'readability',
      }));
    });

    it.each([
      {
        name: 'redirects to a document URL',
        response: {
          status: 200,
          data: '%PDF-1.7 not parsed',
          headers: { 'content-type': 'text/html' },
          url: 'https://example.com/post.pdf',
        },
      },
      {
        name: 'returns an explicit document Content-Type',
        response: {
          status: 200,
          data: '%PDF-1.7 not parsed',
          headers: { 'content-type': 'application/pdf' },
          url: 'https://example.com/post',
        },
      },
    ])('keeps valid RSS content when canonical enrichment %s', async ({ response }) => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [{
          title: 'RSS fallback article',
          link: 'https://example.com/post',
          isoDate: new Date().toISOString(),
          content: '<p>valid RSS body</p>',
          contentSnippet: 'valid RSS summary',
        }],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);
      mockHttpService.request.mockResolvedValue(response);

      await service.fetchSource(source.id);

      expect(mockContentExtractionService.extract).not.toHaveBeenCalled();
      expect(mockArticlesService.create).toHaveBeenCalledWith(expect.objectContaining({
        rawContent: '<p>valid RSS body</p>',
        summaryFromFeed: 'valid RSS summary',
      }));
    });

    it('drops a definite direct PDF RSS item before any fetch or parse', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [{ title: 'PDF item', link: 'https://example.com/guide.pdf', content: 'pdf feed data' }],
      });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);

      await service.fetchSource(source.id);

      expect(mockHttpService.request).not.toHaveBeenCalled();
      expect(mockContentExtractionService.extract).not.toHaveBeenCalled();
      expect(mockArticlesService.create).not.toHaveBeenCalled();
    });

    it('does not fetch canonical content for dated old or title-duplicate items', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({ items: [
        { title: 'Old', link: 'https://example.com/old-2', isoDate: new Date(Date.now() - 169 * 3600000).toISOString() },
        { title: 'Duplicate', link: 'https://example.com/dup-2', isoDate: new Date().toISOString() },
      ] });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'earlier' });

      await service.fetchSource(source.id);

      expect(mockHttpService.request).not.toHaveBeenCalled();
    });

    it('does not queue an item dated in the future', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({ items: [{ title: 'Future post', link: 'https://example.com/future', isoDate: new Date(Date.now() + 86400000).toISOString() }] });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);
      await service.fetchSource(source.id);
      expect(mockArticlesService.create).toHaveBeenCalledWith(expect.objectContaining({
        status: ArticleStatus.SKIPPED,
        skipReason: ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE,
      }));
      expect(mockArticlesService.updateStatus).not.toHaveBeenCalled();
      expect(mockQueueService.addAnalyzeArticleJob).not.toHaveBeenCalled();
    });

    it('does not use an untrusted generic visible canonical date', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({ items: [{ title: 'Visible date', link: 'https://example.com/visible', contentSnippet: 'short' }] });
      mockArticlesService.findByUrlHash.mockResolvedValue(null);
      mockArticlesService.findByTitleHashInLastDays.mockResolvedValue(null);
      mockHttpService.request.mockResolvedValue({ data: '<html></html>' });
      mockContentExtractionService.extract.mockReturnValue({
        success: true, method: 'readability', title: 'Visible date', content: '<p>long content</p>', textContent: 'long content',
        publishedAt: new Date().toISOString(), publicationDateSource: 'visible', publicationDateTrusted: false,
      });
      await service.fetchSource(source.id);
      expect(mockHttpService.request).toHaveBeenCalledWith(expect.objectContaining({
        method: 'GET',
        url: 'https://example.com/visible',
      }));
      expect(mockArticlesService.create).toHaveBeenCalledWith(expect.objectContaining({
        publishedAt: null,
        status: ArticleStatus.SKIPPED,
        skipReason: ArticleSkipReason.MISSING_PUBLICATION_DATE,
      }));
      expect(mockQueueService.addAnalyzeArticleJob).not.toHaveBeenCalled();
    });

    it('skips an item with neither link nor guid, and one with no title, without throwing', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockResolvedValue({
        items: [{ title: 'No link' }, { link: 'https://example.com/no-title' }],
      });

      await service.fetchSource(source.id);

      expect(mockArticlesService.create).not.toHaveBeenCalled();
      expect(mockSourcesService.updateLastChecked).toHaveBeenCalledWith(source.id);
    });

    it('logs and swallows the error when the feed itself fails to parse, without updating lastCheckedAt', async () => {
      const source = buildRssSource();
      mockSourcesService.findOne.mockResolvedValue(source);
      mockParseURL.mockRejectedValue(new Error('network down'));

      await expect(service.fetchSource(source.id)).rejects.toThrow('network down');

      expect(mockSourcesService.updateLastChecked).not.toHaveBeenCalled();
    });
  });

  describe('WEB source type branch', () => {
    it('delegates entirely to WebSourceFetcherService and never touches the rss-parser path', async () => {
      const source = buildWebSource();
      mockSourcesService.findOne.mockResolvedValue(source);

      await service.fetchSource(source.id);

      expect(mockWebSourceFetcherService.fetchSource).toHaveBeenCalledWith(source, 'attempt');
      expect(mockParseURL).not.toHaveBeenCalled();
      expect(mockArticlesService.create).not.toHaveBeenCalled();
    });
  });

  it('does not ingest a legacy unsupported source type', async () => {
    const source = { ...buildRssSource(), type: 'github_release' as SourceType };
    mockSourcesService.findOne.mockResolvedValue(source);

    await expect(service.fetchSource(source.id)).rejects.toThrow(
      'Unsupported source type cannot be ingested',
    );
    expect(mockSourcesService.beginIngestionAttempt).not.toHaveBeenCalled();
    expect(mockParseURL).not.toHaveBeenCalled();
  });
});
jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));
