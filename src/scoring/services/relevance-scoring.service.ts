import { Injectable } from '@nestjs/common';
import { getRecencyScore } from '../../common/util/recency-score.util';
import {
  DEFAULT_SCORING_CONFIG,
  PROTECT_SCORING_WEIGHTS,
  ScorableArticle,
  ScoringConfig,
  ScoringProfile,
  ScoringResult,
} from '../scoring.types';
import { DigestDirection } from '../../digest/entities/digest-item.entity';

// Scoring is pure; callers resolve database inputs before invoking it.
@Injectable()
export class RelevanceScoringService {
  computeScore(
    article: ScorableArticle,
    profile: ScoringProfile,
    direction: DigestDirection,
    config: ScoringConfig = DEFAULT_SCORING_CONFIG,
  ): ScoringResult {
    const technologyMatch = this.computeTaxonomyOverlap(
      article.technologyIds ?? article.technologyInterestIds,
      profile.technologyIds ?? profile.technologyInterestIds,
    );
    const interestMatch = this.computeTaxonomyOverlap(
      article.interestIds ?? [],
      profile.interestIds ?? [],
    );
    const qualityScore = article.analysis.qualityScore ?? 50;
    const recencyScore = getRecencyScore(
      article.analysis.article.publishedAt,
      config.recencyFreshHours,
      config.recencyRecentHours,
    );

    const weights = direction === DigestDirection.PROTECT ? PROTECT_SCORING_WEIGHTS : config.weights;
    const divisor = direction === DigestDirection.PROTECT ? 0.6 : 0.55;
    const technologyContribution = (technologyMatch * weights.technologyMatch) / divisor;
    const interestContribution = (interestMatch * weights.interestMatch) / divisor;
    const qualityContribution = (qualityScore * weights.qualityScore) / divisor;
    const recencyContribution = (recencyScore * weights.recency) / divisor;
    const coreScore = technologyContribution + interestContribution + qualityContribution + recencyContribution;

    const sourcePreferenceAdjustment =
      profile.sourcePreferenceAdjustments?.get(article.analysis.article.sourceId) ?? 0;

    // Keep the bounded source adjustment additive to the weighted base score.
    const score = coreScore + sourcePreferenceAdjustment;

    return {
      eligible: true,
      score,
      breakdown: {
        direction,
        technologyMatch,
        technologyContribution,
        interestMatch,
        interestContribution,
        qualityScore,
        qualityContribution,
        recencyScore,
        recencyContribution,
        sourcePreferenceAdjustment,
      },
    };
  }

  private computeTaxonomyOverlap(articleIds: string[], profileIds: string[]): number {
    // Untagged articles retain the established neutral taxonomy score.
    if (articleIds.length === 0) return 50;
    const matchCount = articleIds.filter((id) => profileIds.includes(id)).length;
    if (matchCount === 0) return 0;
    if (matchCount === 1) return 60;
    if (matchCount === 2) return 80;
    return 100;
  }

}
