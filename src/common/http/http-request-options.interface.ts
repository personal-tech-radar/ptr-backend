export interface HttpRequestOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: any;
  timeout?: number;
  retries?: number;
  retryDelay?: number;
  /** Defaults to 'json'. Set to 'text' for non-JSON bodies (HTML, XML, plain text). */
  responseType?: 'json' | 'text';
  /** Optional byte ceiling for response bodies. Unbounded unless a caller opts in. */
  maxResponseBytes?: number;
  /** Opt-in article fetch guard: reject explicit non-HTML content before reading the body. */
  requireHtmlResponse?: boolean;
  /** Opt-in logging classification for optional article ingestion only. */
  optionalArticleIngest?: boolean;
}
