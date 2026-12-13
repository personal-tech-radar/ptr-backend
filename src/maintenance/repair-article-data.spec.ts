import { ArticleStatus } from '../articles/entities/article.entity';
import {
  isTrustedPublicationDateSource,
  isTrustedRepairPublicationDate,
  isUsableRepairPublicationDate,
  parseRepairOptions,
  shouldSkipUndatedPendingAnalysis,
} from './repair-article-options';
import { getRepairStatus } from './repair-article-options';

describe('repair article options', () => {
  it('requires an explicit source or article scope at runtime', () => {
    expect(parseRepairOptions(['--source', 'OpenAI Blog'])).toEqual(
      expect.objectContaining({ source: 'OpenAI Blog', article: undefined, apply: false }),
    );
    expect(parseRepairOptions(['--article=article-1', '--apply', '--backup', '/tmp/backup.dump'])).toEqual(
      expect.objectContaining({ article: 'article-1', apply: true, backupPath: '/tmp/backup.dump' }),
    );
  });

  it('only treats structured publication metadata as trusted', () => {
    expect(isTrustedPublicationDateSource('json_ld')).toBe(true);
    expect(isTrustedPublicationDateSource('opengraph')).toBe(true);
    expect(isTrustedPublicationDateSource('visible')).toBe(false);
    expect(isTrustedPublicationDateSource('frontmatter')).toBe(false);
    expect(isTrustedPublicationDateSource(null)).toBe(false);
  });

  it('accepts only an explicitly source-trusted visible date in addition to structured metadata', () => {
    expect(isTrustedRepairPublicationDate('visible')).toBe(false);
    expect(isTrustedRepairPublicationDate('visible', true)).toBe(true);
    expect(isTrustedRepairPublicationDate('frontmatter', true)).toBe(true);
    expect(isTrustedRepairPublicationDate(null, true)).toBe(false);
    expect(isTrustedRepairPublicationDate('unverified', true)).toBe(false);
  });

  it('does not request analysis for a dates-only repair', () => {
    expect(getRepairStatus({
      currentStatus: ArticleStatus.ANALYZED,
      nextPublishedAt: new Date('2026-12-08T12:00:00Z'),
      now: new Date('2026-12-09T00:00:00Z'),
      substantive: true,
      requiresAnalysis: false,
    })).toBeUndefined();
  });

  it('does not leave repaired old content pending analysis', () => {
    expect(getRepairStatus({
      currentStatus: ArticleStatus.ANALYZED,
      nextPublishedAt: new Date('2020-01-01T00:00:00Z'),
      now: new Date('2026-12-09T00:00:00Z'),
      substantive: true,
      requiresAnalysis: true,
    })).toBe(ArticleStatus.SKIPPED);
  });

  it('does not treat a future publication date as recent', () => {
    expect(getRepairStatus({
      currentStatus: ArticleStatus.NEW,
      nextPublishedAt: new Date('2026-12-10T00:00:00Z'),
      now: new Date('2026-12-09T00:00:00Z'),
      substantive: true,
      requiresAnalysis: true,
    })).toBe(ArticleStatus.SKIPPED);
  });

  it('does not permit a future trusted canonical date to become a repair date', () => {
    const future = new Date('2026-12-10T00:00:00Z');
    expect(isUsableRepairPublicationDate(future, new Date('2026-12-09T00:00:00Z'))).toBe(false);
  });

  it('marks an undated pending row for safe queue reconciliation', () => {
    expect(shouldSkipUndatedPendingAnalysis(ArticleStatus.PENDING_ANALYSIS, null)).toBe(true);
    expect(shouldSkipUndatedPendingAnalysis(ArticleStatus.NEW, null)).toBe(false);
  });

  it('queues repaired recent content even when the previous row was skipped', () => {
    expect(getRepairStatus({
      currentStatus: ArticleStatus.SKIPPED,
      nextPublishedAt: new Date('2026-12-08T12:00:00Z'),
      now: new Date('2026-12-09T00:00:00Z'),
      substantive: true,
      requiresAnalysis: true,
    })).toBe(ArticleStatus.PENDING_ANALYSIS);
  });
});
