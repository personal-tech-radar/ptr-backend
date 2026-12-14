export const DEFAULT_DIGEST_CANDIDATE_MIN_QUALITY_SCORE = 72;
export const DEFAULT_DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE = 60;

function getScoreSetting(name: string, defaultValue: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return defaultValue;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`${name} must be a finite number between 0 and 100; received "${raw}"`);
  }
  return value;
}

/** Resolve the thresholds applied after direction classification and before digest ranking. */
export function getDigestCandidateThresholds(): {
  minQualityScore: number;
  minRelevanceScore: number;
} {
  return {
    minQualityScore: getScoreSetting(
      'DIGEST_CANDIDATE_MIN_QUALITY_SCORE',
      DEFAULT_DIGEST_CANDIDATE_MIN_QUALITY_SCORE,
    ),
    minRelevanceScore: getScoreSetting(
      'DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE',
      DEFAULT_DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE,
    ),
  };
}
