# Operations runbook

## ptr-local: one stack, in this order

Use the backend checkout with sibling `../ptr-frontend` and `../ptr-admin` checkouts. Copy
`.env.example` to `.env` and set real local values for database credentials, `API_KEY`, JWT secrets,
`OPENAI_API_KEY`, `OPENAI_MODEL`, `RESEND_API_KEY`, admin bootstrap credentials and URLs. Never put
credentials in Compose files, logs, reports or commits. The backend and migration are the only
services that receive the complete `.env`; portal/admin receive only their proxy configuration.

```bash
docker compose -p ptr-local -f docker-compose.local.yml config --quiet
docker compose -p ptr-local -f docker-compose.local.yml up -d --build --wait
docker compose -p ptr-local -f docker-compose.local.yml ps -a
curl -fsS http://127.0.0.1:3300/health
```

Compose starts healthy PostgreSQL/Redis/mail, runs `migrate` to completion, then starts backend,
portal and admin. Stable loopback ports are backend `3300`, portal `4300`, admin `4301`, and the
in-memory Resend-compatible mailbox `3400`. Inspect mail with
`GET http://localhost:3400/api/messages?to=user@example.com`; it is local sensitive data only.
Stop with `docker compose -p ptr-local -f docker-compose.local.yml down`; never use `-v` for routine cleanup.

## Digest evidence smoke

Use an isolated local account and the real local `.env` credentials. Verify email and onboarding first,
then submit supported test jobs through the existing admin-authenticated digest trigger or the
BullMQ queue path used by the scheduler. There is no public "send digest" endpoint. Supported API
checks are `GET /admin/digests`, `GET /admin/digests/:id`, `POST /admin/digests/trigger`,
`POST /admin/digests/:id/resend`, `GET /admin/digest-archive`, and mailbox inspection. For promotion,
use three different articles in three successful scheduled Daily issues; previews, resend, failures,
Weekly and duplicate articles must not advance progress. Check source coverage/promotion evidence and
candidate maturity after each issue. Preserve real data and clean only uniquely created fixtures.

## Migrations and production

```bash
npm run build
npm run migration:run:prod
npm run migration:show:prod
npm run start:prod
```

Production deploy runs automatically on a push to `main` in `.github/workflows/deploy-prod.yml`.
The required pull-request test/build gate runs before merge; the production workflow then runs its
own test job, builds and pushes the commit-addressed `sha-${GITHUB_SHA}` tag plus `prod`, and calls
the migration webhook before the backend deployment webhook. Production runs share one non-canceling concurrency
group, so a later `main` push waits rather than canceling an in-progress deployment. Required secrets
are `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, `IMAGE_NAME`, `DOKPLOY_BACKEND_MIGRATE_WEBHOOK_URL`,
and `DOKPLOY_BACKEND_WEBHOOK_URL`; values stay in GitHub Secrets.

Developer workflow is: work on a feature branch → push branch → open PR to the requested base → review
and merge → verify production health and migration state. The workflow is not a substitute for
checking the deployed `/health`, migration state, queue health and mailbox/provider behavior.

## Playwright handoff and reports

Run focused backend checks before handing the stack to portal/admin Playwright. Record backend image
revision, Compose health, migration state, API credentials source (never values), mailbox URL and
known data fixtures. Frontend/admin browser suites must target the same `ptr-local` ports and real
backend, not a mocked API. Read M0–M7 reports before final acceptance; mark any claim not freshly
replayed as unverified, especially candidate 0→1→2→3, digest exclusions/resend/preview and admin
queue/status evidence.

## Local business-data reset

`ResetLocalBusinessData1797000300000` is intentionally a no-op in the standard TypeORM migration
chain. To erase the configured non-production local database, use the explicit operator command:

```bash
PTR_ALLOW_FULL_DATA_RESET=yes npm run reset:local-business-data
```

The command refuses production and is never run by application startup or migration execution.

The dashboard contract accepts an optional `period` query (`allTime`, `24h`, `7d`, or `30d`) and
returns all four named metric blocks plus `selectedPeriod`; clients should render the selected block.
`queueHealth` and `backendHealth.uptimeSeconds` are live runtime values, not historical period values.
Historical per-period queue counts are intentionally not fabricated.
