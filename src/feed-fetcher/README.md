# Ingestion

## Purpose and architecture

Ingestion fetches each global source once, persists publications idempotently, and queues analysis.
`FeedFetcherService` coordinates RSS/Atom and web fetchers; source health transitions are recorded by
the sources service.

## Queues and data flow

The primary feed-fetch queue receives one source/time-bucket job for each due source. Web extraction
may delegate hang-prone rendering to the isolated browser queue, then rejoins the same pipeline.
Articles are upserted by URL hash and sent to the separate analysis queue. RSS/Atom dates and
structured web dates are preserved; malformed or absent dates remain null instead of being replaced
with ingestion time. Undated or stale web publications are retained but are not queued for analysis.

## Invariants and extension

Only one ingestion job runs per source, internal HTTP retries count as one logical attempt, and a
successful attempt resets source health. Add protocols to the existing coordinator rather than
creating a parallel ingestion path.

Official GitHub Releases and advisory/vulnerability sources use the same RSS/Atom or web ingestion path as
editorial sources. Their articles are analyzed normally and are restricted to Protect by source role; release
notes from ordinary editorial sources are not eligible for Discover.

## Canonical RSS content

For each new, nonduplicate RSS/Atom item with an in-window or missing publication date, ingestion attempts one canonical-page HTTP request regardless of feed-body length. Known old/future items and URL/title duplicates avoid this request. Successful extraction supplies the canonical body without a length comparison against feed HTML. A valid feed date is preserved; a missing date can be recovered independently from trusted canonical metadata. HTTP/extraction failure retains the feed content. Missing/old/future dates still finalize as skipped instead of reaching paid analysis.

The HTTP client defaults to three retries (four transport attempts); the feed queue allows three job attempts. Persisted items are deduplicated on a repeated job. Before persistence, a repeatedly failing operation can reach twelve transport attempts across those layers; no new retry loop is introduced.
