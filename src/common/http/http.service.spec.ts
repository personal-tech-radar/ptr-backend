import { HttpService } from './http.service';

describe('HttpService', () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not retry permanent 403 responses, including non-JSON bodies', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      headers: { get: () => null, entries: () => [] },
      text: async () => '<html>blocked</html>',
    } as unknown as Response);
    const service = new HttpService(logger as any);

    await expect(service.getText('https://example.com/blocked')).rejects.toThrow(
      'HTTP 403: Forbidden',
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      'HTTP request failed after all retries',
      expect.objectContaining({ status: 403, attempts: 1 }),
    );
  });

  it('enforces an opted-in response byte cap while reading text', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/html', entries: () => [] },
      text: async () => 'too large',
    } as unknown as Response);
    const service = new HttpService(logger as any);

    await expect(
      service.getText('https://example.com/article', undefined, {
        retries: 0,
        maxResponseBytes: 3,
      }),
    ).rejects.toThrow('response body exceeded 3 bytes');
  });

  it.each([403, 404, 429])(
    'logs optional article %s as WARN while keeping unrelated failures as ERROR',
    async (status) => {
    logger.warn.mockClear();
    logger.error.mockClear();
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status,
      statusText: status === 403 ? 'Forbidden' : status === 404 ? 'Not Found' : 'Too Many Requests',
      headers: { get: () => null, entries: () => [] },
      text: async () => 'blocked',
    } as unknown as Response);
    const service = new HttpService(logger as any);

    await expect(
      service.getText('https://example.com/article', undefined, {
        retries: 0,
        optionalArticleIngest: true,
      }),
    ).rejects.toThrow(`HTTP ${status}:`);
    expect(logger.warn).toHaveBeenCalledWith(
      'HTTP request failed after all retries',
      expect.objectContaining({ status }),
    );
    expect(logger.error).not.toHaveBeenCalled();

    logger.warn.mockClear();
    logger.error.mockClear();
    await expect(
      service.getText('https://example.com/api', undefined, { retries: 0 }),
    ).rejects.toThrow(`HTTP ${status}:`);
    expect(logger.error).toHaveBeenCalledWith(
      'HTTP request failed after all retries',
      expect.objectContaining({ status }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );
});
