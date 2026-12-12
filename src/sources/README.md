# Source discovery and onboarding

`SourceCandidatesService` is the single candidate-verification coordinator. Authenticated URL
submission persists a pending candidate and enqueues verification. Taxonomy discovery first verifies
the proposed entry point and real article links, then persists only a fetchable candidate. Both paths
reuse URL identity, HTTP retry, feed validation, sitemap and Cheerio discovery, content extraction,
and the isolated Playwright fallback.

## Entry points and applicability

- `POST /source-discovery/sources` accepts a URL from a signed-in user and reports accepted,
  existing, already rejected, invalid, or terminal rejection outcomes.
- A genuinely new technology or interest queues one taxonomy-level proposal job. Source proposal no
  longer depends on legacy content-stream keys.
- The proposal LLM returns up to five `{ name, url, expectedSourceType, reason, breadth }` candidates; `breadth` is `broad` or `specialist`, and the taxonomy only guides relevance.
  Selecting an existing taxonomy row creates no discovery job and consumes no quota.

## Candidate lifecycle

A submitted candidate is `pending` while queued. Deterministic verification makes it `verified` or
`rejected`. Taxonomy proposals are verified before candidate persistence, so homepages, individual
articles, unreachable feeds/listings, and listings without a reachable article link are not stored as
candidates. A verified candidate owns or reuses a normal `Source` in `candidate` status. RSS/Atom
candidates store the reachable RSS/Atom feed URL; web candidates store the validated section URL and replayable
discovery recipe.

Legacy discovery records are retained only for migration and audit history. Current discovery
accepts validated RSS/Atom feeds and web article sections; it does not use a release-specific
source type.

Candidate sources are enabled and enter the existing scheduler, RSS/web fetchers, deduplication,
ingestion-attempt accounting, and article-analysis queue. Successful ingestion deliberately preserves
`candidate` status until three distinct publications from that source appear in successfully sent
scheduled Daily digests. Repeated failures remain
accounted and disable a candidate source after the existing six-failure threshold.

Identity precedence is repository coordinates, canonical/feed/redirect URLs, normalized URL, then
domain plus meaningful exact path. Domain alone never merges unrelated platform sections. Candidate
coverage records the originating taxonomy and origin without requiring a retired content stream.
Existing equivalent sources are reused and receive only the missing taxonomy relationship.

## Limits, retries, and idempotency

Selection has no five-item product cap. A database-backed rolling 24-hour quota atomically reserves
at most ten combined new-taxonomy/source-submission discovery operations.
Known selections and known URLs do not reserve quota. PostgreSQL advisory transaction locking makes
concurrent reservation safe. BullMQ job IDs use taxonomy or candidate identity to prevent duplicate
concurrent work. One taxonomy discovery request row records the logical operation and moves through
`queued`, `running`, and `completed` or `failed`; BullMQ retries increment attempt metadata on that
same row. Administrator retry explicitly replaces retained completed/failed deterministic history,
prepares delayed executable work before committing the queued state, and compensates queue work if
the PostgreSQL transaction fails. Provider failures are converted to safe domain errors before
BullMQ persists failed history. Existing HTTP and queue retry policies are reused; no second retry
loop exists.

## Health and coverage

One exhausted ingestion job is one logical attempt. Failures 1–2 remain active, failure 3 becomes
degraded, and failure 6 becomes disabled. Success restores active with zero failures. Disabled
sources are never scheduled automatically and can be recovered through admin validation/activation.

Admin coverage is paginated and filterable by taxonomy kind/entity, source
status, active count, and zero-active coverage. Coverage rows also expose observed-article counts
and their evidence provenance. Source responses keep maturity separate from operational health and
expose scheduled-Daily promotion progress capped at 0–3. Candidate responses expose the linked
source's maturity/health and the same progress without treating candidate status as source health.

The `VerifyTaxonomySourceCandidates` migration rollback is deliberately fail-fast when taxonomy-only
coverage rows exist. It does not delete those rows; archive or migrate them before retrying a
rollback in a controlled maintenance window.

Technology discovery may also propose operational sources such as official GitHub Releases and recurring
security/advisory or vulnerability listings. These remain ordinary RSS/Atom/web sources at the transport
boundary, but are persisted with `role: operational` and `eligibleDirections: ["protect"]`; specialist
vulnerability publications use `role: specialist`, remain eligible for both directions, and carry a
Protect preference. Editorial
sources default to both Discover and Protect. Direct article URLs and legal/policy destinations remain
rejected.
