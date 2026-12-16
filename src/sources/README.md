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
`rejected`. Taxonomy proposals are verified before candidate persistence, so unreachable
feeds/listings and listings without a reachable publication link are not stored as candidates. URL
shape and content-extraction heuristics do not veto a source after discovery has supplied reachable
same-host links. A verified candidate owns or reuses a normal `Source` in `candidate` status. RSS/Atom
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

Source proposal and article analysis are separate AI workflows. Proposal transport is bounded to a
worst-case 18 requests; the optional structural fallback is bounded to 30 requests per day and is
disabled by default. These source budgets are not part of the article/digest A + U example. Source
role and eligible directions remain deterministic inputs to feed and digest selection.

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

Administrators can use `POST /admin/sources/ingest` with `{ "selection": "all" }` or
`{ "selection": "selected", "ids": ["<uuid>"] }`. Selected requests accept at most 500 unique
UUIDs. `all` walks enabled, nondeleted RSS/Atom/Web sources in candidate, active, or degraded
operational states using UUID keyset pages of 100. Each request captures one five-minute ingestion
bucket and reuses the existing deterministic feed-fetch job identity. The response returns accepted,
already-queued, skipped/ineligible, and enqueue-failed counts plus at most 100 sanitized details and
a truncation flag; it reports enqueue acceptance, not worker completion. Fetching, extraction,
publication-date handling, and article analysis remain in their existing worker chain.

For each accepted source, the request performs one eligibility lookup, one deterministic queue-job
existence check, and one feed-fetch enqueue; it makes no provider calls. The feed queue has three
attempts and each logical ingestion attempt uses the existing HTTP client's three retries (four
transport attempts), for a maximum of twelve feed transport attempts per failing source before
terminal source-health handling. A web fetch may additionally use the existing isolated browser
queue, and newly persisted articles may enter the existing one-attempt global analysis queue; those
downstream calls are bounded by their worker contracts and are not performed by this endpoint. The
five-minute scheduler continues its normal due-source scan. Manual `all` intentionally scales with
the full eligible source dataset and can outlive an HTTP deadline, so a lost response must not be
automatically replayed.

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
sources default to both Discover and Protect. Legal/policy destinations remain rejected; an
article-shaped submitted URL is not rejected by URL shape or content extraction when discovery
supplies reachable same-host publication links.

## Verification without URL-shape vetoes

Candidate verification does not classify the entry page by URL depth, slug words, or readable text. After discovery it checks reachable same-publication links; content classification belongs to global enrichment. Links observed in the submitted listing or its feed may use unrelated URL paths.

When initial discovery returns a sitemap, verification makes one direct Cheerio pass over the submitted listing for every origin and taxonomy kind. A successful direct result replaces the sitemap result so unrelated site-wide URLs cannot stand in for the chosen section. This adds the existing robots/page pass (normally two logical GETs), followed by at most five existing link probes; it adds no model request or recurring process. With current retries, this pass plus the five probes has a conservative maximum of 25 transport attempts, excluding the earlier discovery/probe work. Sitemap-only results retain conservative ownership checks when direct evidence is unavailable.

Ingestion has no automatic host-specific Honeycomb/Strapi path blacklist. Discovered URLs proceed through the same host/configured-path checks, fetch, deduplication, extraction and publication-date handling.

Content extraction attempts Readability without a preliminary blog-path/article-markup veto. Generic primary-content preservation retains publication headings, headers, package/version details and fixes when the statistical reader would omit them. Explicit publication-date labels are read only from primary content; footer/related dates are excluded. Existing old/missing/future publication-date skips remain separate from content classification.

## Working model instructions

Initial interest discovery uses only `instructions/propose-taxonomy-sources.md`; initial technology discovery uses only `instructions/propose-technology-sources.md`. Each complete Markdown instruction contains the topic placeholder and becomes one rendered message. There is no shared initial-request instruction.

When the first round verifies no editorial source, the processor explicitly requests one editorial follow-up, even when the rejected-URL list is empty. The accepted retry Markdown remains separate and unchanged; both the main topic and retry placeholders are rendered. At most two logical proposal calls occur in one job execution.

The optional source-structure fallback is universal across editorial articles, advisories, incidents and releases. A valid `method: null`, `articleLinkSelector: null`, `entryUrls: []` response is a terminal negative, not a Cheerio recipe. Missing/unknown methods are malformed. Neither outcome saves a recipe or triggers repair AI. A positive strategy still requires deterministic verification before persistence. Empty instructions cannot reach the provider.
