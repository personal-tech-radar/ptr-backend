# Scoring

## Purpose

`RelevanceScoringService` is a pure deterministic service shared by the personal feed, digest
builders, and anonymous preview. Callers resolve database-backed inputs before invoking it.

## Formula

The scorer receives the resolved Discover or Protect direction and uses the corresponding
normalized formula:

```text
Discover = (0.25 × qualityScore + 0.20 × interestMatch + 0.10 × recencyScore) / 0.55 + sourceAdjustment
Protect  = (0.25 × qualityScore + 0.25 × technologyMatch + 0.10 × recencyScore) / 0.60 + sourceAdjustment
```

The irrelevant taxonomy factor has zero contribution in each direction. Taxonomy overlap remains
neutral 50 for an untagged article, 0 for no overlap, 60 for one match, 80 for two, and 100 for
three or more. Missing quality uses neutral 50. Recency uses the shared fresh/recent/older buckets.
The recorded breakdown includes the raw values, direction, and each formula contribution.

## Invariants

- The service is deterministic for identical input and configuration.
- Taxonomy and source filters are resolved before scoring; scoring reads no legacy catalog data.
- Global article analysis is user-independent.
- Source adjustments are bounded and cannot permanently exclude a source.
- Feed and digest callers share this implementation.
