import { ArticleSkipReason } from './entities/article.entity';

export const ARTICLE_ANALYSIS_CUTOFF_HOURS = 78;

export function getArticleSkipReason(
  publishedAt: Date | null,
  now = new Date(),
): ArticleSkipReason | null {
  if (!publishedAt) return ArticleSkipReason.MISSING_PUBLICATION_DATE;
  if (publishedAt > now) return ArticleSkipReason.PUBLICATION_DATE_IN_FUTURE;

  const cutoff = new Date(now.getTime() - ARTICLE_ANALYSIS_CUTOFF_HOURS * 60 * 60 * 1000);
  return publishedAt < cutoff ? ArticleSkipReason.PUBLICATION_DATE_TOO_OLD : null;
}
