import { getDigestCandidateThresholds } from './digest-config';

describe('digest candidate configuration', () => {
  const originalQuality = process.env.DIGEST_CANDIDATE_MIN_QUALITY_SCORE;
  const originalRelevance = process.env.DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE;

  afterEach(() => {
    if (originalQuality === undefined) delete process.env.DIGEST_CANDIDATE_MIN_QUALITY_SCORE;
    else process.env.DIGEST_CANDIDATE_MIN_QUALITY_SCORE = originalQuality;
    if (originalRelevance === undefined) delete process.env.DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE;
    else process.env.DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE = originalRelevance;
  });

  it('uses the approved defaults', () => {
    delete process.env.DIGEST_CANDIDATE_MIN_QUALITY_SCORE;
    delete process.env.DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE;
    expect(getDigestCandidateThresholds()).toEqual({ minQualityScore: 72, minRelevanceScore: 60 });
  });

  it.each(['NaN', 'Infinity', '-1', '101'])('rejects invalid score %s', (value) => {
    process.env.DIGEST_CANDIDATE_MIN_QUALITY_SCORE = value;
    expect(() => getDigestCandidateThresholds()).toThrow(
      'DIGEST_CANDIDATE_MIN_QUALITY_SCORE must be a finite number between 0 and 100',
    );
  });
});
