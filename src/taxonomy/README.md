# Taxonomy

## Purpose

This module owns the global `TechnologyInterest` catalog and user selection tables. Technologies and
interests share one table and are distinguished by `kind`.

## Discovery flow

1. `TechnologyInterestCommandService.createOrReuse` passes the name to the resolver.
2. Resolution checks normalized same-kind names, aliases, and similarity matches before creating a
   row.
3. A new catalog row or a user's newly added selection can schedule one deterministic
   `taxonomy-{id}` BullMQ job. A durable per-taxonomy timestamp limits automatic discovery to
   once per seven days, and a locked taxonomy row prevents concurrent scheduling. Existing
   selections do not retrigger discovery unless they recover committed, unscheduled intent or a
   missing queued job after cooldown. User links and their initial intent commit atomically.
   Cancelling a pending job marks its request failed immediately while retaining the cooldown;
   administrator retry remains a separate manual action.
4. `TaxonomySourceDiscoveryProcessor` asks the configured LLM for structured source proposals.
5. Technologies and interests are used as taxonomy signals for source discovery and personalization.
6. Every proposal enters the shared sources candidate coordinator for normalization, deduplication,
   retries, extraction, relevance validation, activation, or terminal rejection.
7. The active source retains only the taxonomy relationship that caused discovery.
8. Normal ingestion persists publications; pre-analysis skips unsupported items and relevant items
   continue to one global analysis row and deterministic score.
9. The initiating user's feed becomes eligible when its taxonomy matches the article.

Discovery requests are business records, not one row per retry. Their lifecycle is `queued` →
`running` → `completed` or `failed`; retry count and last error remain on the same row.

## Invariants

- Catalog rows are unique by kind and normalized identity.
- User selection replacement is set-based and transactional.
- Interests never discover releases or security.
- No manual candidate approval is required.
- Failed candidates retain a terminal reason.
- Repeated selection consumes no quota and only recovers failed enqueue intent or cancelled
  queued work after cooldown; a newly added existing selection can schedule discovery only after
  cooldown and without an in-flight job.

## Extension points

Add matching rules in the resolver, proposal changes in the processor/prompt, and validation changes
in `src/sources`. Keep candidate persistence and onboarding centralized in the sources module.

## Manual discovery

Administrators can `POST /admin/technology-interests/discover-sources` with `{ "selection": "all" }`
or `{ "selection": "selected", "ids": ["<uuid>"] }`. Selected requests accept at most 500 unique
UUIDs; `all` walks nondeleted, nonmerged taxonomy rows in UUID keyset pages of 100. The endpoint
reuses the single-entry manual retry path, so completed/failed discovery can be deliberately rerun
and an existing pending job is reported as already queued. It returns bounded (100-item) details,
counts, and a truncation flag; it reports enqueue acceptance, not worker completion.

Each accepted row makes one database-locked retry preparation and one existing BullMQ enqueue. One
discovery job has three BullMQ attempts; each execution makes one proposal call and makes one further
proposal call only when its first round verifies no editorial source, so the ceiling is six **proposal**
calls per job (SDK retries remain zero). This count excludes onboarding and source-structure calls and
is not a lifetime cap for a taxonomy entry. Candidate verification then uses its existing bounded
HTTP/extraction and candidate-queue rules. The five-minute recovery sweep still runs
for user-selected rows and may revisit stale or zero-coverage rows only after the seven-day scheduler
cooldown; it does not create a second per-row retry loop. A manual `all` request intentionally scales
with the full eligible catalog and can outlive an HTTP deadline; partial acceptance is reported only
in the response that reaches the caller.
