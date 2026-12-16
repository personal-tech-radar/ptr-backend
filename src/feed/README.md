# Personal feed

## Purpose and architecture

The personal feed scores globally analyzed articles against the authenticated user's profile and
groups them by local calendar date. `FeedQueryService` owns selection; the shared relevance-scoring
service is also used by digests.

## Data flow and cache

Direction, technology/interest taxonomy, quality, freshness, and the bounded personal source
adjustment form the deterministic score documented in the main README. Direction is resolved before
sorting and the normal feed applies a per-day cap. Redis keys combine the user profile version;
TTL removes unreachable entries after invalidation.

`GET /feed?saved=true` is the unbounded saved-only view. It loads every non-deleted saved article
for the authenticated user across all publication dates, ignores date/day/taxonomy/source filters,
does not apply the normal per-day cap, and returns only non-empty publication-date groups. The
saved relationship remains authoritative when profile or global classification data changes; the
ordinary deleted-article, deleted-analysis, analyzed-status, and deleted-source rules still apply.
Saving and unsaving increment the user's feed-cache version so the next request observes the
relationship change.

## Invariants and extension

No per-user LLM call or mandatory user/article relevance row is allowed. Results never cross user
cache identities, and returned external links use permanent tracking redirects. Add filters in the
query DTO, database candidate query, and cache-key normalization together.

`GET /feed/statistics` returns the rolling last-24-hour pipeline counters plus
`selectedForRadar` calculated from the authenticated user's personalized feed. It accepts the
same feed filters and requires a verified email and completed onboarding.
