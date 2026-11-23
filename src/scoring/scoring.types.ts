import {
  ArticleAnalysis,
  ArticleComplexityLevel,
} from '../ai-analysis/entities/article-analysis.entity';
import { UserLevel } from '../users/entities/user.entity';

export interface ScoringProfile {
  technologyInterestIds: string[];
  technologyIds?: string[];
  interestIds?: string[];
  /** @deprecated Compatibility shape; ignored by the Discover/Protect scorer. */
  contentStreamIds?: string[];
  /** @deprecated Compatibility shape; complexity is no longer level-gated. */
  level?: UserLevel | null;
  // sourceId -> adjustment (existing ±8-range value from UserSourcePreference)
  sourcePreferenceAdjustments?: Map<string, number>;
}

export interface ScorableArticle {
  // Caller must ensure `analysis.article` is loaded (sourceId, publishedAt needed).
  analysis: ArticleAnalysis;
  // Resolved from ArticleTechnologyInterest, pre-merged by caller.
  technologyInterestIds: string[];
  technologyIds?: string[];
  interestIds?: string[];
  // mainStreamId + secondary ArticleStream ids, pre-merged by caller.
  streamIds: string[];
}

export interface ScoringConfig {
  weights: {
    technologyMatch: number;
    interestMatch: number;
    complexityMatch: number;
    qualityScore: number;
    recency: number;
  };
  recencyFreshHours: number;
  recencyRecentHours: number;
}

export interface ScoringResultBreakdown {
  technologyMatch: number;
  interestMatch: number;
  complexityMatch: number;
  qualityScore: number;
  recencyScore: number;
  sourcePreferenceAdjustment: number;
}

export interface ScoringResult {
  // false ONLY on content-stream mismatch — per-article feedback is a soft penalty, not a
  // hard exclusion (see RelevanceScoringService).
  eligible: boolean;
  score: number;
  breakdown: ScoringResultBreakdown;
}

// Reuses DigestBuilderService's DAILY_CONFIG recency window (12h fresh / 24h recent) as the
// default — the same values already used for the digest's own recency scoring.
export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: {
    technologyMatch: 0.25,
    interestMatch: 0.2,
    complexityMatch: 0.2,
    qualityScore: 0.25,
    recency: 0.1,
  },
  recencyFreshHours: 12,
  recencyRecentHours: 24,
};

export const COMPLEXITY_MATCH_TABLE: Record<ArticleComplexityLevel, number> = {
  [ArticleComplexityLevel.BEGINNER]: 50,
  [ArticleComplexityLevel.INTERMEDIATE]: 50,
  [ArticleComplexityLevel.ADVANCED]: 50,
};
