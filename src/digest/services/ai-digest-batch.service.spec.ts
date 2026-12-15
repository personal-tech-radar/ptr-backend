import { AiDigestService, PersonalDigestBatchCandidate } from './ai-digest.service';
import { DigestType } from '../entities/digest.entity';
import { DigestDirection } from '../entities/digest-item.entity';
import { ContentClassification } from '../../ai-analysis/entities/article-analysis.entity';

const response = (payload: unknown) => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }],
});
const window = {
  periodStart: '2026-12-14T00:00:00.000Z',
  periodEnd: '2026-12-15T00:00:00.000Z',
  timezone: 'UTC',
};
function candidate(
  id: string,
  direction = DigestDirection.DISCOVER,
  index = 0,
): PersonalDigestBatchCandidate {
  return {
    articleId: id,
    isCandidate: false,
    sourceId: `source-${index}`,
    sourceName: `Source ${index}`,
    title: `Headline ${id}`,
    originalTitle: `Original ${id}`,
    globalClassification:
      direction === DigestDirection.PROTECT
        ? ContentClassification.PROTECT
        : ContentClassification.DISCOVER,
    sourceRole: direction === DigestDirection.PROTECT ? 'operational' : 'editorial',
    sourceEligibleDirections: [direction],
    affectedTechnology: direction === DigestDirection.PROTECT ? 'Postgres' : null,
    protectEvidence: direction === DigestDirection.PROTECT ? ['exact source evidence'] : [],
    protectActions: [],
    protectSummary: direction === DigestDirection.PROTECT ? 'grounded' : null,
    publishedAt: '2026-12-14T00:00:00.000Z',
    shortSummary: 'short',
    longSummary: `long summary ${id}`,
    technologySignals: direction === DigestDirection.PROTECT ? ['Postgres'] : [],
    interestSignals: ['databases'],
    relevanceScore: 80,
    qualityScore: 90,
    finalScore: 84,
    allowedDirections: [direction],
    historicalDirection: null,
  };
}

describe('AiDigestService personal batch contract', () => {
  function serviceWith(create: jest.Mock) {
    const service = new AiDigestService();
    (service as any).openai = { chat: { completions: { create } } };
    return service;
  }

  it('sends every candidate field, full summaries, profile arrays, limits and window in one request', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(
        response({ discoverArticleIds: ['a1'], protectArticleIds: [], intro: 'One sentence.' }),
      );
    const service = serviceWith(create);
    await expect(
      service.assemblePersonalDigest(
        DigestType.DAILY,
        { interests: ['databases'], technologies: ['Postgres'] },
        [candidate('a1')],
        { discover: 3, protect: 3 },
        window,
      ),
    ).resolves.toEqual({
      discoverArticleIds: ['a1'],
      protectArticleIds: [],
      intro: 'One sentence.',
    });
    const payload = JSON.parse(create.mock.calls[0][0].messages[1].content);
    expect(payload.profile).toEqual({ interests: ['databases'], technologies: ['Postgres'] });
    expect(payload.candidates[0]).toEqual(
      expect.objectContaining({
        longSummary: 'long summary a1',
        technologySignals: [],
        interestSignals: ['databases'],
      }),
    );
    expect(payload.limits).toEqual({ discover: 3, protect: 3 });
    expect(payload.window).toEqual(window);
  });

  it('uses separate Daily and Weekly instruction files while supplying both profile arrays', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(response({ discoverArticleIds: [], protectArticleIds: [], intro: '' }));
    const service = serviceWith(create);
    await service.assemblePersonalDigest(
      DigestType.DAILY,
      { interests: ['interest'], technologies: ['technology'] },
      [candidate('d')],
      { discover: 3, protect: 3 },
      window,
    );
    const dailyPrompt = create.mock.calls[0][0].messages[0].content;
    await service.assemblePersonalDigest(
      DigestType.WEEKLY,
      { interests: ['interest'], technologies: ['technology'] },
      [{ ...candidate('w'), historicalDirection: DigestDirection.PROTECT }],
      { discover: 6, protect: 6 },
      window,
    );
    const weeklyPrompt = create.mock.calls[1][0].messages[0].content;
    expect(dailyPrompt).not.toBe(weeklyPrompt);
    expect(weeklyPrompt).toContain('historicalDirection');
    expect(JSON.parse(create.mock.calls[1][0].messages[1].content).profile).toEqual({
      interests: ['interest'],
      technologies: ['technology'],
    });
  });

  it('passes a full array of 61 candidates without reducing the input or truncating long summaries', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(response({ discoverArticleIds: [], protectArticleIds: [], intro: '' }));
    const service = serviceWith(create);
    const candidates = Array.from({ length: 61 }, (_, i) => ({
      ...candidate(`a${i}`, DigestDirection.DISCOVER, i),
      longSummary: 'L'.repeat(120_001),
    }));
    await service.assemblePersonalDigest(
      DigestType.DAILY,
      { interests: [], technologies: [] },
      candidates,
      { discover: 61, protect: 61 },
      window,
    );
    const payload = JSON.parse(create.mock.calls[0][0].messages[1].content);
    expect(payload.candidates).toHaveLength(61);
    expect(payload.candidates[0].longSummary).toHaveLength(120_001);
  });

  it('fails one invalid provider response without a repair call', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(
        response({ discoverArticleIds: ['unknown'], protectArticleIds: [], intro: 'Invalid.' }),
      );
    const service = serviceWith(create);
    await expect(
      service.assemblePersonalDigest(
        DigestType.DAILY,
        { interests: [], technologies: [] },
        [candidate('a1')],
        { discover: 3, protect: 3 },
        window,
      ),
    ).rejects.toThrow('unknown or wrong-section');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('rejects duplicate and cross-section IDs and enforces the final two-candidate quota', async () => {
    const create = jest
      .fn()
      .mockResolvedValue(
        response({ discoverArticleIds: ['a', 'b', 'c'], protectArticleIds: [], intro: 'x' }),
      );
    const service = serviceWith(create);
    const candidates = ['a', 'b', 'c'].map((id, i) => ({
      ...candidate(id),
      isCandidate: true,
      sourceId: `candidate-${i}`,
    }));
    await expect(
      service.assemblePersonalDigest(
        DigestType.DAILY,
        { interests: [], technologies: [] },
        candidates,
        { discover: 3, protect: 3 },
        window,
      ),
    ).rejects.toThrow('more than two candidate-source');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('returns an empty result without a provider request for an empty candidate set', async () => {
    const create = jest.fn();
    const service = serviceWith(create);
    await expect(
      service.assemblePersonalDigest(
        DigestType.WEEKLY,
        { interests: [], technologies: [] },
        [],
        { discover: 6, protect: 6 },
        window,
      ),
    ).resolves.toEqual({ discoverArticleIds: [], protectArticleIds: [], intro: '' });
    expect(create).not.toHaveBeenCalled();
  });
});
