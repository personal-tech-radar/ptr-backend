export function isGithubReleaseFeedUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const segments = parsed.pathname.split('/').filter(Boolean);
    return (
      parsed.hostname.toLowerCase().replace(/^www\./, '') === 'github.com' &&
      segments.length >= 3 &&
      (segments[2].toLowerCase() === 'releases.atom' || segments[2].toLowerCase() === 'releases')
    );
  } catch {
    return false;
  }
}

const LEGAL_PATH_PREFIXES = new Set([
  'term',
  'terms',
  'agreement',
  'agreements',
  'legal',
  'privacy',
  'policy',
  'policies',
  'cookie',
  'cookies',
]);

/** Reject policy/legal destinations without excluding ordinary publication sections. */
export function isDisallowedSourcePath(value: string): boolean {
  try {
    const segments = decodeURIComponent(new URL(value).pathname)
      .toLowerCase()
      .split('/')
      .filter(Boolean)
      .map((segment) => segment.split(/[-_]/u)[0]);
    return segments.some((segment) => LEGAL_PATH_PREFIXES.has(segment));
  } catch {
    return false;
  }
}
