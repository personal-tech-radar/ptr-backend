import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { DigestDirection } from '../digest/entities/digest-item.entity';

export interface ScoringProfile {
  technologyInterestIds: string[];
  technologyIds?: string[];
  interestIds?: string[];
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
}

export interface ScoringConfig {
  weights: {
    technologyMatch: number;
    interestMatch: number;
    qualityScore: number;
    recency: number;
  };
  recencyFreshHours: number;
  recencyRecentHours: number;
}

export interface ScoringResultBreakdown {
  direction: DigestDirection;
  technologyMatch: number;
  technologyContribution: number;
  interestMatch: number;
  interestContribution: number;
  qualityScore: number;
  qualityContribution: number;
  recencyScore: number;
  recencyContribution: number;
  sourcePreferenceAdjustment: number;
}

export interface ScoringResult {
  eligible: boolean;
  score: number;
  breakdown: ScoringResultBreakdown;
}

// Direction formulas are normalized independently so the irrelevant taxonomy factor has zero
// contribution: Discover=(.25Q+.20I+.10F)/.55+A; Protect=(.25Q+.25T+.10F)/.60+A.
export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: { technologyMatch: 0, interestMatch: 0.2, qualityScore: 0.25, recency: 0.1 },
  recencyFreshHours: 12,
  recencyRecentHours: 24,
};

export const PROTECT_SCORING_WEIGHTS: ScoringConfig['weights'] = {
  technologyMatch: 0.25,
  interestMatch: 0,
  qualityScore: 0.25,
  recency: 0.1,
};

export function resolveDirection(
  analysis: Pick<ArticleAnalysis, 'materialType' | 'releaseData' | 'securityData'> & {
    article: {
      title: string;
      source?: {
        role?: string | null;
        preferredDirection?: string | null;
        eligibleDirections?: string[] | null;
      };
    };
    shortSummary?: string | null;
    tags?: string[] | null;
  },
  persisted?: DigestDirection | null,
): DigestDirection {
  const source = analysis.article.source;
  const forcedProtect =
    source?.role === 'operational' ||
    analysis.materialType === 'release_notes' ||
    analysis.releaseData != null;
  const configured = source?.eligibleDirections;
  const allows = (direction: DigestDirection): boolean =>
    !Array.isArray(configured) || configured.length === 0 || configured.includes(direction);
  if (forcedProtect) {
    return DigestDirection.PROTECT;
  }
  if (persisted && allows(persisted)) return persisted;
  if (allows(DigestDirection.PROTECT) && !allows(DigestDirection.DISCOVER)) {
    return DigestDirection.PROTECT;
  }
  const text = [
    analysis.article.title,
    analysis.shortSummary,
    ...(analysis.tags ?? []),
    JSON.stringify(analysis.securityData ?? {}),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const inferred = /security|vulnerab|breach|exploit|cve[- ]?\d|attack|threat|outage|incident|deprecat|patch|bug|backup|disaster|hardening|compliance/.test(
    text,
  ) ? DigestDirection.PROTECT : DigestDirection.DISCOVER;
  return allows(inferred)
    ? inferred
    : inferred === DigestDirection.PROTECT
      ? DigestDirection.DISCOVER
      : DigestDirection.PROTECT;
}
