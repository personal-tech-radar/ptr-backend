import { ArticleSkipReason } from './entities/article.entity';
import { ARTICLE_ANALYSIS_CUTOFF_HOURS, getArticleSkipReason } from './article-date-policy';

describe('article date policy', () => {
  const now = new Date('2026-12-12T12:00:00.000Z');

  it('uses a 168-hour cutoff and admits the exact boundary', () => {
    expect(ARTICLE_ANALYSIS_CUTOFF_HOURS).toBe(168);
    expect(
      getArticleSkipReason(
        new Date(now.getTime() - ARTICLE_ANALYSIS_CUTOFF_HOURS * 60 * 60 * 1000),
        now,
      ),
    ).toBeNull();
  });

  it('skips publications older than the cutoff', () => {
    expect(
      getArticleSkipReason(
        new Date(now.getTime() - (ARTICLE_ANALYSIS_CUTOFF_HOURS * 60 * 60 * 1000 + 1)),
        now,
      ),
    ).toBe(ArticleSkipReason.PUBLICATION_DATE_TOO_OLD);
  });

  it('continues to skip missing and future publication dates', () => {
    expect(getArticleSkipReason(null, now)).toBe(ArticleSkipReason.MISSING_PUBLICATION_DATE);
    expect(getArticleSkipReason(new Date(now.getTime() + 1), now)).toBe(
      ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE,
    );
  });
});
