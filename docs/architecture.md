# Backend architecture

This document is the current backend contract for the Discover/Protect product. It is derived from
`src/app.module.ts`, the NestJS modules, TypeORM entities, migrations through
`1798000300000-RemoveComplexityScoring`, and the M0–M7 handoff reports.

## Runtime boundaries

- **NestJS API** exposes health, public API-key content, user JWT routes, permanent redirects and
  administrator JWT routes. Controllers validate/adapt transport data and delegate to services.
- **PostgreSQL/TypeORM** is the source of truth for users, technology/interest taxonomy, sources,
  source candidates and coverage, articles and analyses, feed actions, digests, delivery facts,
  immutable sent archives, admin records and operational history. Synchronization is disabled;
  migrations are authoritative.
- **Redis/BullMQ** carries deterministic ingestion, analysis, browser, taxonomy-discovery and
  digest jobs. The Playwright worker is isolated because browser work can hang or be slow.
- **OpenAI** performs structured taxonomy source proposals, one global article enrichment, and
  personal Daily/Weekly batch selection. **Resend** delivers stored digest and account messages. `OPENAI_API_KEY` and
  `RESEND_API_KEY` are functional requirements for those provider-backed features: their SDK
  clients are initialized by the owning services (OpenAI during module initialization and Resend
  when `MailService` is constructed), rather than by a centralized `AppModule` credential check.
  Missing values can therefore prevent the relevant provider from initializing or make its
  operations fail; credentials are never logged or committed.

## End-to-end data flow

1. A technology or interest is created or selected. New taxonomy discovery is queued once per
   cooldown, and source proposals enter the shared candidate verifier.
2. Verified feed or web-section candidates become `candidate` sources. Fetching deduplicates
   publications, records health/attempts and queues one global article enrichment.
3. Analysis stores the global `contentClassification` (`discover`, `protect`, `both`, or
   `rejected`), quality, taxonomy, short/long summaries and security/release metadata. Feed and
   digest scoring is deterministic and user-specific; article analysis is global. Direction is
   resolved for ranking and passed to the shared scorer.
4. A five-minute scheduler sweep evaluates ingestion, weekly-deduplicated cleanup, and local-time
   digest eligibility. Daily sends all eligible publications in one personal batch request and
   selects up to the configured section limits (three per section by default). There are no
   arbitrary input-count/byte caps or candidate-dropping passes. At most two candidate-source
   publications per section are allowed in the final Daily result. Daily and Weekly load separate
   Markdown instructions. Assembly errors persist terminal failed issues; failed empty builds
   cannot be mailed or silently regenerated on same-period reuse.
5. A successful scheduled Daily send writes a delivery fact and distinct source/article evidence.
   A candidate becomes `active` at three distinct successfully delivered scheduled Daily facts.
   Weekly reads only those Daily facts, preserves each stored direction, and caps each direction at
   six (12 total).
6. Stored digest bodies, action UUIDs and selection snapshots are immutable for retries and archive
   reads. New emails contain Discover, Protect and a `/radar` View all link. Historical stream labels
   remain only in archived payloads.

## Access model

| Boundary             | Contract                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Public/no credential | health, registration and account flows, public preview, redirects, email actions, digest pages |
| `X-API-KEY`          | public article/feed/catalog reads                                                              |
| User JWT             | profile/onboarding, taxonomy, personal feed, saved articles, feedback, source submission       |
| Administrator JWT    | `/admin/**`, including dashboard, queues, source maturity, coverage and archive                |

## Persistence invariants

- User selection changes invalidate the versioned feed cache; unrelated background jobs do not block
  profile writes.
- Scheduled Daily success is the only Candidate→Active promotion evidence. Preview, resend, failure,
  Weekly and duplicate `(source, article)` observations do not count.
- Sent archives are snapshots with no foreign keys to mutable live graph rows. Historical archive
  payloads and migrations are preserved; live complexity scoring was removed by a forward migration
  without rewriting sent archives.
- Soft deletion is used for users, sources and articles. TypeORM migrations have explicit `up` and
  `down` behavior; rollback of taxonomy-only coverage fails closed rather than deleting evidence.

## Evidence and historical context

The milestone evidence is recorded in the ignored local handoff reports: [M0](../reports/m0-backend.md),
[M1](../reports/m1-backend.md), [M2](../reports/m2-backend.md), [M3](../reports/m3-backend.md),
[M4](../reports/m4-backend.md), [M5](../reports/m5-backend.md), [M6](../reports/m6-backend.md),
and [M7 final review](../reports/2026-11-23-m7-final-review.md). These are local evidence artifacts,
not production runtime dependencies. Historical archived issues may contain old stream labels; that
does not make the retired stream model active.

## AI budgets and scale examples

There is no per-user classifier, separate AI pre-screen, semantic repair request, or automatic
historical re-enrichment. Enrichment normally makes one provider request per eligible article.
Only a provider-reported context overflow permits one additional technical request with a contiguous
prefix; the initial request contains the full extracted text. SDK retries are disabled and analysis
and digest BullMQ jobs use one attempt. Digest assembly makes one request per user/issue with all
eligible records; it never silently drops records to make the payload fit. An oversized or malformed
digest request terminates as a persisted failed issue.

For A new articles and U issues, normal request count is A + U; at most 2A + U HTTP attempts if every
enrichment first receives a context-overflow error. For 1,000 articles and 100 issues that is
1,100 normal requests or up to 2,100 attempts with those technical fallbacks. Database and payload
work may cover U × A records (100,000 in that example); one batch per user does not make this volume
constant. Unchanged source proposal transport (worst case 18 attempts per discovery) and optional
structural fallback (10 logical calls/day, up to 30 transport attempts, disabled by default) are
separate budgets. Only agreed candidate-source quality/relevance thresholds 72/60 remain; public
article/feed queries do not have an additional quality-50 veto.
