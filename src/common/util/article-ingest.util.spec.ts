import {
  getContentType,
  hasNonHtmlArticleExtension,
  isHtmlArticleContentType,
  isOptionalArticleIngestStatus,
} from './article-ingest.util';

describe('article-ingest util', () => {
  it('blocks document URLs before an article parser sees them but allows extensionless pages', () => {
    expect(hasNonHtmlArticleExtension('https://example.com/whitepaper.pdf')).toBe(true);
    expect(hasNonHtmlArticleExtension('https://example.com/posts/observability')).toBe(false);
  });

  it('accepts HTML and missing Content-Type while rejecting explicit non-HTML responses', () => {
    expect(isHtmlArticleContentType('text/html; charset=utf-8')).toBe(true);
    expect(isHtmlArticleContentType(undefined)).toBe(true);
    expect(isHtmlArticleContentType('application/pdf')).toBe(false);
    expect(getContentType({ 'Content-Type': 'text/html' })).toBe('text/html');
  });

  it.each([403, 404, 429])('classifies optional article HTTP %s as a warning', (status) => {
    expect(isOptionalArticleIngestStatus(Object.assign(new Error('HTTP error'), { status }))).toBe(
      true,
    );
  });
});
