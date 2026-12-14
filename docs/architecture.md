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
- **OpenAI** performs structured taxonomy source proposals, article pre-analysis and global full
  analysis. **Resend** delivers stored digest and account messages. `OPENAI_API_KEY` and
  `RESEND_API_KEY` are functional requirements for those provider-backed features: their SDK
  clients are initialized by the owning services (OpenAI during module initialization and Resend
  when `MailService` is constructed), rather than by a centralized `AppModule` credential check.
  Missing values can therefore prevent the relevant provider from initializing or make its
  operations fail; credentials are never logged or committed.

## End-to-end data flow

1. A technology or interest is created or selected. New taxonomy discovery is queued once per
   cooldown, and source proposals enter the shared candidate verifier.
2. Verified feed or web-section candidates become `candidate` sources. Fetching deduplicates
   publications, records health/attempts and queues pre-analysis, then one global full analysis.
3. Analysis stores quality, taxonomy, short/long summaries and security/release metadata. Feed and
   digest scoring is deterministic and user-specific; article analysis is global. Direction is
   resolved before ranking/capping and passed to the shared scorer.
4. A five-minute scheduler sweep evaluates ingestion, cleanup and local-time digest eligibility.
   Daily selection assigns each chosen publication exactly one `discover` or `protect` direction,
   with a maximum of three per direction and at most two reserved candidate opportunities.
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
