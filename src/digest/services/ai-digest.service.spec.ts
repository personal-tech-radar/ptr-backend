import { APIConnectionError, APIConnectionTimeoutError } from 'openai';
import { AiDigestService } from './ai-digest.service';
import { DigestType } from '../entities/digest.entity';

const response = {
  model: 'test-model',
  usage: null,
  choices: [
    {
      finish_reason: 'stop',
      message: {
        content: JSON.stringify({
          discoverCandidateIndexes: [0],
          protectCandidateIndexes: [],
          intro: 'Intro',
        }),
      },
    },
  ],
} as any;

const profile = { interests: ['distributed systems'], technologies: ['Postgres'] };
const candidates = [
  {
    articleId: 'article-1',
    allowedDirections: ['discover'],
  },
] as any;
const limits = { discover: 3, protect: 3 };
const window = {
  periodStart: '2026-12-07T00:00:00.000Z',
  periodEnd: '2026-12-14T00:00:00.000Z',
  timezone: 'UTC',
};

describe('AiDigestService provider retry policy', () => {
  let service: AiDigestService;

  beforeEach(() => {
    jest.useFakeTimers();
    service = new AiDigestService();
    (service as any).openai = { chat: { completions: { create: jest.fn() } } };
  });

  afterEach(() => jest.useRealTimers());

  it('retries one Weekly transport timeout with the identical request and returns the recovery', async () => {
    const create = (service as any).openai.chat.completions.create as jest.Mock;
    create.mockRejectedValueOnce(new APIConnectionTimeoutError()).mockResolvedValueOnce(response);

    const result = service.assemblePersonalDigest(
      DigestType.WEEKLY,
      profile,
      candidates,
      limits,
      window,
      { retryTransportErrors: true },
    );
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toEqual({
      discoverArticleIds: ['article-1'],
      protectArticleIds: [],
      intro: 'Intro',
    });

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
  });

  it('persists the provider failure path by rethrowing after the single retry', async () => {
    const create = (service as any).openai.chat.completions.create as jest.Mock;
    const error = new APIConnectionError({ message: 'connection refused' });
    create.mockRejectedValue(error);

    const result = service.assemblePersonalDigest(
      DigestType.WEEKLY,
      profile,
      candidates,
      limits,
      window,
      { retryTransportErrors: true },
    );
    const expectation = expect(result).rejects.toBe(error);
    await jest.advanceTimersByTimeAsync(1_000);
    await expectation;
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('does not retry transport failures by default for other flows', async () => {
    const create = (service as any).openai.chat.completions.create as jest.Mock;
    const error = new APIConnectionError({ message: 'connection refused' });
    create.mockRejectedValue(error);

    await expect(
      service.assemblePersonalDigest(DigestType.DAILY, profile, candidates, limits, window),
    ).rejects.toBe(error);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('does not retry malformed responses or make a provider call for an empty pool', async () => {
    const create = (service as any).openai.chat.completions.create as jest.Mock;
    create.mockResolvedValue({ ...response, choices: [] });

    await expect(
      service.assemblePersonalDigest(DigestType.WEEKLY, profile, candidates, limits, window, {
        retryTransportErrors: true,
      }),
    ).rejects.toThrow('completion ended');
    expect(create).toHaveBeenCalledTimes(1);

    create.mockClear();
    await expect(
      service.assemblePersonalDigest(DigestType.WEEKLY, profile, [], limits, window, {
        retryTransportErrors: true,
      }),
    ).resolves.toEqual({ discoverArticleIds: [], protectArticleIds: [], intro: '' });
    expect(create).not.toHaveBeenCalled();
  });
});
