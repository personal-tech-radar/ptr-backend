export function isGithubReleaseFeedUrl(value: string): boolean {
  try {
    return isGithubReleaseUrl(value) && /\/releases\.atom\/?$/iu.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

/** GitHub repository release pages and their Atom feed are one operational source family. */
export function isGithubReleaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const segments = parsed.pathname.split('/').filter(Boolean);
    return (
      parsed.hostname.toLowerCase().replace(/^www\./, '') === 'github.com' &&
      segments.length >= 3 &&
      /^releases(?:\.atom)?$/u.test(segments[2].toLowerCase())
    );
  } catch {
    return false;
  }
}

export function isOperationalSourceUrl(value: string): boolean {
  if (isGithubReleaseFeedUrl(value)) return true;
  try {
    const path = new URL(value).pathname.toLowerCase();
    return /\/(?:security\/advisories|security-advisories|advisories|vulnerabilities)(?:\/|$)/u.test(
      path,
    );
  } catch {
    return false;
  }
}

const LEGAL_PATH_PREFIXES = new Set([
  'term',
  'terms',
  'terms-and-conditions',
  'agreement',
  'agreements',
  'legal',
  'legal-notice',
  'privacy',
  'policy',
  'policies',
  'cookie',
  'cookies',
  'cookie-settings',
  'cookie-preferences',
]);

const EDITORIAL_POLICY_PATHS = new Set([
  'policy-engineering',
  'policy-as-code',
  'policy-management',
  'policy-design',
]);

/** Reject policy/legal destinations without excluding ordinary publication sections. */
export function isDisallowedSourcePath(value: string): boolean {
  try {
    const segments = decodeURIComponent(new URL(value).pathname)
      .toLowerCase()
      .split('/')
      .filter(Boolean)
      .map((segment) => segment.replace(/\/+$/u, ''));
    return segments.some((segment) => {
      if (EDITORIAL_POLICY_PATHS.has(segment)) return false;
      if (LEGAL_PATH_PREFIXES.has(segment)) return true;
      return /^(?:term|terms|agreement|agreements|privacy|cookie|cookies)[-_](?:of[-_]service|service|policy|policies|notice|notices)$/u.test(
        segment,
      );
    });
  } catch {
    return false;
  }
}
