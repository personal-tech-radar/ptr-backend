import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { ScoringResult } from '../scoring/scoring.types';
import { DigestDirection } from '../digest/entities/digest-item.entity';

// Extends ScoringModule's ScorableArticle with the one extra bit the feed's capping/distribution
// algorithm needs: whether this candidate must always be included regardless of personalization
// eligibility (true only for the saved=true path — see coder.md decision on the 30-day-floor
// exemption for saved articles).
export interface FeedCandidate {
  analysis: ArticleAnalysis;
  technologyInterestIds: string[];
  technologyIds?: string[];
  interestIds?: string[];
  alwaysInclude: boolean;
}

export interface FeedScoredCandidate {
  candidate: FeedCandidate;
  result: ScoringResult;
  direction?: DigestDirection | null;
}
