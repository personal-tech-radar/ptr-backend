# Scheduler and processing pipeline

## Responsibility

`SchedulerService` is the only cron orchestrator. Every five minutes it schedules due ingestion,
digest sweeps, and technical-history cleanup. Heavy work runs in BullMQ processors.

The same five-minute sweep checks taxonomy discovery. A taxonomy with no active source is a
coverage gap and is eligible for discovery; otherwise a completed or failed request is eligible
again after the seven-day discovery cooldown. The durable per-taxonomy request row and BullMQ
job ID make the sweep idempotent, so an in-flight or recently scheduled request is reported as
not scheduled rather than duplicated. Discovery diagnostics are emitted as
`source_discovery_diagnostics_total` outcomes: `not_scheduled`, `scheduled`,
`verified_candidate`, `ingestion_success`, and `article_rejection` (with a rejection code).

## Ingestion

Ingestion cadence belongs to enabled sources and the scheduler's five-minute sweep; it is no
longer partitioned by the retired content-stream catalog. A source produces one deterministic job
for its due window. Source health and the last successful attempt control whether it is scheduled.

The primary ingestion queue uses deterministic source/time-bucket IDs, persisted attempts, and
idempotent article upserts. The browser queue is only an isolated Playwright sub-step. Analysis and
digest queues remain separate. Pre-analysis checks taxonomy relevance; skipped articles
remain stored, while relevant articles continue to one global full-analysis row.

## Digests and timezones

The digest sweep evaluates 09:00 daily and Friday 14:00 weekly in each user's IANA timezone within
the five-minute window. Daily eligibility includes Saturday and Sunday. Local period keys and a
unique digest identity prevent duplicate generation across overlapping sweeps and restarts. Delivery
retries reuse the stored body and action identifiers.

Message links use the externally reachable `APP_URL` configured for the environment.

## Cache and retention

Feed cache versions are user-scoped and expire by TTL after invalidation.

BullMQ handles completed/failed job retention. Scheduled cleanup removes technical records older than
`TECHNICAL_HISTORY_RETENTION_DAYS`; articles, sources, final candidate outcomes, digests, openings,
saves, feedback, aggregates, health, and coverage remain business history.

## Extension points

Change source cadence in `ingestion-schedule.service.ts`, digest eligibility in the digest sweep
service, and retention policy in the cleanup service. Keep this five-minute orchestrator as the only
time-based coordinator.
