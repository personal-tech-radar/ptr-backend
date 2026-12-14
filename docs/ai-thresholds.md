# AI and digest selection thresholds

The candidate-quality gate runs after direction classification and before digest ranking.
Its defaults are configurable with finite values from 0 through 100:

- `DIGEST_CANDIDATE_MIN_QUALITY_SCORE` — default `72`.
- `DIGEST_CANDIDATE_MIN_RELEVANCE_SCORE` — default `60`.

Other active numeric selection limits are intentionally unchanged:

- Daily digest: up to 3 Discover and 3 Protect publications.
- Weekly digest: up to 6 Discover and 6 Protect publications.
- Candidate-source promotion: 3 distinct publications in successfully sent scheduled Daily digests.
- Protect batch prompt: at most the section limit supplied by the builder; the service bounds its input to 100 candidates.
- Candidate quality still excludes opinion material and `shouldIncludeInDailyDigest=false` unless grounded Protect evidence permits it.

These limits are selection policy, not AI score thresholds, and are not controlled by the two
candidate-score environment variables.
