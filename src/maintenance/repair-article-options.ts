import { ArticleStatus } from '../articles/entities/article.entity';

export type RepairOptions = {
  apply: boolean;
  datesOnly: boolean;
  source?: string;
  article?: string;
  backupPath?: string;
};

const RECENT_REPAIR_HOURS = 78;

/** Decide the post-repair state without allowing an invalidated old article to remain analyzable. */
export function getRepairStatus(input: {
  currentStatus: ArticleStatus;
  nextPublishedAt: Date | null;
  now: Date;
  substantive: boolean;
  requiresAnalysis: boolean;
}): ArticleStatus | undefined {
  if (!input.requiresAnalysis || !input.substantive) return undefined;

  const ageMs = input.nextPublishedAt ? input.now.getTime() - input.nextPublishedAt.getTime() : null;
  const isRecent = ageMs !== null && ageMs >= 0 && ageMs <= RECENT_REPAIR_HOURS * 3600000;
  if (!isRecent) return ArticleStatus.SKIPPED;

  return ArticleStatus.PENDING_ANALYSIS;
}

export function shouldSkipUndatedPendingAnalysis(
  status: ArticleStatus,
  publishedAt: Date | null,
): boolean {
  return status === ArticleStatus.PENDING_ANALYSIS && !publishedAt;
}

export function isUsableRepairPublicationDate(date: Date | null, now: Date): boolean {
  return Boolean(date) && (date as Date).getTime() <= now.getTime();
}

export function parseRepairOptions(argv: string[]): RepairOptions {
  const valueAfter = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const valueFor = (flag: string): string | undefined => {
    const inline = argv.find((arg) => arg.startsWith(`${flag}=`));
    return inline?.slice(flag.length + 1) || valueAfter(flag);
  };
  return {
    apply: argv.includes('--apply'),
    datesOnly: argv.includes('--dates-only'),
    source: valueFor('--source'),
    article: valueFor('--article'),
    backupPath: valueFor('--backup') ?? process.env.PTR_REPAIR_BACKUP_PATH,
  };
}

export function isTrustedPublicationMethod(method: string | null): boolean {
  return method === 'json_ld' || method === 'opengraph';
}

export function isTrustedPublicationDateSource(source: string | null | undefined): boolean {
  return source === 'json_ld' || source === 'opengraph';
}

/** Only explicit structured metadata or a source-specific primary date may change publishedAt. */
export function isTrustedRepairPublicationDate(
  source: string | null | undefined,
  sourceMarkedTrusted = false,
): boolean {
  return isTrustedPublicationDateSource(source) ||
    (sourceMarkedTrusted && (source === 'visible' || source === 'frontmatter'));
}
