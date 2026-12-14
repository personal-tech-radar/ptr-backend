import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { DigestDirection } from '../../digest/entities/digest-item.entity';
import { ScorableArticle, ScoringProfile } from '../scoring.types';
import { RelevanceScoringService } from './relevance-scoring.service';

const article = (overrides: Partial<ScorableArticle> = {}): ScorableArticle => ({
  analysis: {
    qualityScore: 80,
    article: { id: 'article', sourceId: 'source', publishedAt: new Date() },
  } as ArticleAnalysis,
  technologyInterestIds: [],
  technologyIds: ['technology'],
  interestIds: ['interest'],
  ...overrides,
});

const profile = (overrides: Partial<ScoringProfile> = {}): ScoringProfile => ({
  technologyInterestIds: [],
  technologyIds: ['technology'],
  interestIds: ['interest'],
  ...overrides,
});

describe('RelevanceScoringService', () => {
  const service = new RelevanceScoringService();

  it('keeps every taxonomy-scored article eligible', () => {
    expect(service.computeScore(article(), profile(), DigestDirection.DISCOVER).eligible).toBe(true);
  });

  it('scores technologies and interests separately and adds only bounded source influence', () => {
    const result = service.computeScore(
      article({ interestIds: ['unrelated'] }),
      profile({ sourcePreferenceAdjustments: new Map([['source', 3]]) }), DigestDirection.DISCOVER,
    );
    expect(result.breakdown.technologyMatch).toBe(60);
    expect(result.breakdown.interestMatch).toBe(0);
    expect(result.breakdown.technologyContribution).toBe(0);
    expect(result.breakdown.sourcePreferenceAdjustment).toBe(3);
    expect(result.score).toBeCloseTo(80 * 0.25 / 0.55 + 100 * 0.1 / 0.55 + 3);
  });

  it('keeps neutral taxonomy scores while zeroing the irrelevant factor', () => {
    const result = service.computeScore(article({ technologyIds: [], interestIds: [] }), profile(), DigestDirection.PROTECT);
    expect(result.breakdown.technologyMatch).toBe(50);
    expect(result.breakdown.technologyContribution).toBeCloseTo(50 * 0.25 / 0.6);
    expect(result.breakdown.interestContribution).toBe(0);
  });

  it('keeps Discover invariant when technology metadata changes', () => {
    const base = article({ technologyIds: ['technology'], interestIds: ['interest'] });
    const changed = article({ technologyIds: ['different-technology'], interestIds: ['interest'] });
    const scoringProfile = profile({ sourcePreferenceAdjustments: new Map([['source', 4]]) });
    const first = service.computeScore(base, scoringProfile, DigestDirection.DISCOVER);
    const second = service.computeScore(changed, scoringProfile, DigestDirection.DISCOVER);

    expect(second.score).toBe(first.score);
    expect(first.breakdown.technologyContribution).toBe(0);
    expect(first.score).toBeCloseTo(
      (80 * 0.25 + first.breakdown.interestMatch * 0.2 + first.breakdown.recencyScore * 0.1) /
        0.55 +
        4,
    );
  });

  it('keeps Protect invariant when interest metadata changes', () => {
    const base = article({ technologyIds: ['technology'], interestIds: ['interest'] });
    const changed = article({ technologyIds: ['technology'], interestIds: ['different-interest'] });
    const scoringProfile = profile({ sourcePreferenceAdjustments: new Map([['source', -3]]) });
    const first = service.computeScore(base, scoringProfile, DigestDirection.PROTECT);
    const second = service.computeScore(changed, scoringProfile, DigestDirection.PROTECT);

    expect(second.score).toBe(first.score);
    expect(first.breakdown.interestContribution).toBe(0);
    expect(first.score).toBeCloseTo(
      (80 * 0.25 + first.breakdown.technologyMatch * 0.25 + first.breakdown.recencyScore * 0.1) /
        0.6 -
        3,
    );
  });
});
