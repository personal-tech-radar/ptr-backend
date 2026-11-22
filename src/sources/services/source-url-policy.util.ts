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
