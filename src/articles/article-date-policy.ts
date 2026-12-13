import { ArticleSkipReason } from './entities/article.entity';

// Admit publications from the preceding week while retaining strict missing/future-date skips.
export const ARTICLE_ANALYSIS_CUTOFF_HOURS = 168;

export function getArticleSkipReason(
  publishedAt: Date | null,
  now = new Date(),
): ArticleSkipReason | null {
  if (!publishedAt) return ArticleSkipReason.MISSING_PUBLICATION_DATE;
  if (publishedAt > now) return ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE;

  const cutoff = new Date(now.getTime() - ARTICLE_ANALYSIS_CUTOFF_HOURS * 60 * 60 * 1000);
  return publishedAt < cutoff ? ArticleSkipReason.PUBLICATION_DATE_TOO_OLD : null;
}
