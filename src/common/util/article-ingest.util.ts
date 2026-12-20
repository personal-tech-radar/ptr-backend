const NON_HTML_ARTICLE_EXTENSIONS = new Set([
  '7z',
  'avi',
  'bmp',
  'csv',
  'doc',
  'docx',
  'gif',
  'ico',
  'jpeg',
  'jpg',
  'json',
  'm4a',
  'mp3',
  'mp4',
  'pdf',
  'png',
  'ppt',
  'pptx',
  'rss',
  'svg',
  'tar',
  'txt',
  'wav',
  'webp',
  'xls',
  'xlsx',
  'xml',
  'zip',
]);

export const ARTICLE_FETCH_TIMEOUT_MS = 15_000;
export const ARTICLE_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** Returns true only for extensions that cannot contain an HTML article page. */
export function hasNonHtmlArticleExtension(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    const extension = pathname.match(/\.([a-z0-9]{1,8})$/)?.[1];
    return extension ? NON_HTML_ARTICLE_EXTENSIONS.has(extension) : false;
  } catch {
    return true;
  }
}

/** Missing Content-Type is tolerated for compatibility; an explicit non-HTML type is not. */
export function isHtmlArticleContentType(contentType?: string): boolean {
  if (!contentType?.trim()) return true;
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
}

export function getContentType(headers?: Record<string, string>): string | undefined {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((name) => name.toLowerCase() === 'content-type');
  return key ? headers[key] : undefined;
}

export function getHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

export function isOptionalArticleIngestStatus(error: unknown): boolean {
  const status = getHttpStatus(error);
  return status === 403 || status === 404 || status === 429;
}

export function isArticleIngestWarningLogged(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { articleIngestWarningLogged?: unknown }).articleIngestWarningLogged === true,
  );
}

export function isArticleIngestRejection(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      (error as { articleRejection?: unknown }).articleRejection === true,
  );
}
