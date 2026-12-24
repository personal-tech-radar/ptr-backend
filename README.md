# Personal Tech Radar Backend

NestJS backend for a multi-user technology radar. PostgreSQL stores users, the global taxonomy,
sources, globally analyzed articles, interactions, and digests. Redis provides BullMQ queues,
versioned feed caches, and exporter-neutral internal counters.

## Architecture

- `auth` and `users`: registration, verification, user JWT/refresh authentication, password
  recovery, onboarding, profiles, and soft deletion.
- `administrators`: separate administrator persistence, short-lived administrator JWTs, bootstrap,
  password rotation, logout revocation, and administrator management.
- `taxonomy`: one `TechnologyInterest` catalog with a `technology`/`interest` discriminator and
  technology/interest catalog and the Discover/Protect digest directions.
- `sources`: taxonomy proposals, deterministic feed/section verification,
  fetchable candidate sources, identity resolution, coverage, health, and administration.
- `feed-fetcher` and `ai-analysis`: global ingestion and one global article enrichment.
  The Playwright queue is an isolated slow sub-step of this same logical pipeline.
- `scoring`, `feed`, and `public-feed`: deterministic personalization and versioned Redis caches.
- `scheduler`, `queue`, and `digest`: one five-minute orchestrator and separate ingestion,
  analysis, browser, discovery, and digest workers.
- `user-actions`: saved articles, first-open tracking, and permanent email actions.
- `common/metrics`: low-cardinality internal counters backed by Redis and structured logs. It is
  deliberately exporter-neutral; Prometheus is not part of MVP3.

Architecture and operations:

- [Current architecture and data boundaries](docs/architecture.md)
- [API/developer contract](docs/api.md)
- [Local, digest, and production runbooks](docs/operational-runbook.md)
- [Production bootstrap and migration notes](docs/production-bootstrap.md)

PlantUML source and rendered images:

- [Container architecture](diagram/context/c4-context.puml) · [PNG](diagram/context/c4-context.png)
- [Delivery and deployment workflow](diagram/workflow/feature-implementation-workflow.puml) · [PNG](diagram/workflow/feature-implementation-workflow.png)

Detailed operational designs:

- [Source discovery and onboarding](src/sources/README.md)
- [Scheduler and processing pipeline](src/scheduler/README.md)
- [Users and profiles](src/users/README.md)
- [Taxonomy](src/taxonomy/README.md)
- [Ingestion](src/feed-fetcher/README.md)
- [AI analysis](src/ai-analysis/README.md)
- [Personal feed](src/feed/README.md)
- [Digests](src/digest/README.md)
- [Redirects and tracking](src/redirects/README.md)
- [User article actions](src/user-actions/README.md)
- [Info pages](src/info-pages/README.md)
- [Production bootstrap migration](docs/production-bootstrap.md)

`APP_URL` is the externally reachable origin embedded in email, tracking, action, and digest-page
links. Local development commonly uses `http://localhost:3300`; staging and production must set
their reachable HTTPS origin. Localhost works only when the recipient can reach that environment.
`FRONT_APP_URL` is the frontend origin used for email verification, password-reset, and digest
`View all` links. Set it to the portal's externally reachable origin (for example,
`https://app.example.com`); it is intentionally not derived from the backend `APP_URL`.

## Unified local stack

From this repository, with sibling `ptr-frontend` and `ptr-admin` checkouts present, create a
private `.env` from `.env.example` and set real `OPENAI_API_KEY` and `OPENAI_MODEL` values plus
the required local credentials. Only backend and its one-shot migration load this file; the
portal receives only the server-side `API_KEY` needed by its proxy. Do not commit `.env`.

```bash
docker compose -p ptr-local -f docker-compose.local.yml config --quiet
docker compose -p ptr-local -f docker-compose.local.yml up -d --build --wait
docker compose -p ptr-local -f docker-compose.local.yml ps -a
```

The stack uses the `ptr-local` project and builds all three applications from their existing
Dockerfiles. PostgreSQL and Redis remain on the private Compose network with persistent named
volumes. The production-mode migration must exit successfully before the backend starts; portal
and admin wait for backend health. Host endpoints are backend `http://localhost:3300/health`,
portal `http://localhost:4300`, and admin `http://localhost:4301/nginx-health`. The admin's
`runtime-config.js` points to port 3300. Backend email links point to port 4300, and local
verification sends through the configured Resend API using the credentials in the ignored backend
`.env`; the backend alone has the full `.env`.

To stop without deleting database or Redis data, run
`docker compose -p ptr-local -f docker-compose.local.yml down` (never add `-v` unless data loss is intended).
Ports 3300, 4300, and 4301 must be free before startup.

The `ResetLocalBusinessData1797000300000` migration is fail-closed because it is discovered by
normal production migration loading. Keep `PTR_ALLOW_FULL_DATA_RESET` unset in `.env`; for the
explicitly approved local reset, pass `PTR_ALLOW_FULL_DATA_RESET=yes` only to that one migration
run and do not persist the variable in Compose configuration.

The unified scheduler runs every five minutes. Daily digests are due every calendar day at 09:00
in each user's timezone; weekly digests are due Friday at 14:00. Both verified email and completed
onboarding are required for normal scheduled delivery.

## Accounts and onboarding

Registration requires email, password, and display name. Onboarding requires an IANA browser
timezone and at least one technology and one interest; GitHub URL is optional.
Technology and interest selection has no five-item product cap. A rolling discovery quota still
limits new taxonomy/source-discovery operations; administrators are not subject to that quota. Users may log in and complete onboarding before verifying their email. Personal
feeds and scheduled digests require both verified email and completed onboarding. Scheduled
delivery also requires `digestSubscribed=true`, which defaults to true and is changed through
`PATCH /users/me`; it is not part of onboarding. Before
onboarding, timezone is null; onboarding persists the browser-provided IANA timezone. Onboarding
requires at least one technology and one interest; legacy stream IDs and experience level are no longer
accepted onboarding inputs.

Users update display name, timezone, digest subscription, and an optional HTTPS `github.com` profile
URL through `PATCH /users/me`. Digest delivery times remain fixed; unsubscribed users are skipped
at sweep, queued-send, retry, and final pre-send checks. Re-submitting onboarding replaces taxonomy selections.
An identical onboarding payload is a no-op for persistence and feed-cache versioning; effective
taxonomy selections are compared as sets. Personal feed `beforeDate`, `dateFrom`, and
`dateTo` accept only real calendar dates in exact `YYYY-MM-DD` form; explicit ranges are inclusive,
interpreted in the user's timezone, and limited by `FEED_MAX_DAYS`. Oversized JSON responses use HTTP 413 with
`PAYLOAD_TOO_LARGE`, while an exhausted discovery quota uses HTTP 429 with
`DISCOVERY_LIMIT_REACHED`.

The local Docker verification stack uses the real Resend route for live verification and
password-reset tests. Set a real `RESEND_API_KEY` and verified `DIGEST_FROM_EMAIL` in the ignored
local `.env`; message bodies and credentials are never written to application logs.

The retired content-stream schema is no longer part of the live product contract. Sent digest
history retains legacy membership details in the immutable `digest_archives` payload; the
temporary rollback archive used while the migration runs is internal database storage and is not
exposed by any product API.

## Global analysis and personalization

Every publication is stored globally. One enrichment request identifies language and content value,
produces the global `contentClassification` (`discover`, `protect`, `both`, or `rejected`), and stores
quality, taxonomy, summaries, and release/security metadata. Valid rejection is persisted as
`rejected`; malformed/provider failures remain `failed`. There is no separate AI pre-screen,
per-user classifier, or automatic historical re-enrichment. Completed results are reused unless
explicitly invalidated. `shortSummary` serves feeds and digests; `longSummary` is a standalone
article-page explanation, normally 250–450 English words with a 500-word ceiling and shorter text
when the source is sparse.

Article summaries remain global. Digest formation assigns each stored item one `discover` or `protect`
direction; the assignment is persisted with the sent digest item. Protect requires source-grounded
evidence tied to one exact technology selected by the user; interest-only or related-technology
evidence is insufficient. Protect explanations can faithfully paraphrase the article; selection uses the saved analysis
without requiring quotations or matching its wording against the source.

Daily model guidance prefers at most two candidate-source publications per section, but the runtime
keeps the response contract as a ranked array and does not hard-fail a valid three-item selection.

For enrichment, the model receives the current taxonomy catalog and article content where available.
Signals resolve to existing canonical technology/interest entries or exact aliases. No new taxonomy entry is silently created by article analysis.
Valid publication dates are preserved; malformed or missing dates remain null and old or undated web
articles are retained for audit but are not queued for analysis.

The enrichment pipeline accepts only primarily English source articles. Non-English articles remain
stored for audit and deduplication, receive an explicit rejected enrichment result, and are excluded
from feeds and digests.

Personal feed, Daily digest, Weekly digest, and public preview use one deterministic scorer. Direction
is resolved before ranking and capping:

```text
Discover = (0.25 × quality + 0.20 × interestMatch + 0.10 × freshness) / 0.55 + sourceAdjustment
Protect  = (0.25 × quality + 0.25 × technologyMatch + 0.10 × freshness) / 0.60 + sourceAdjustment
```

Taxonomy match scores are 0 for no match, 60 for one, 80 for two, and 100 for three or more;
an untagged dimension is neutral at 50. Discover has zero technology contribution; Protect has zero
interest contribution. Source adjustment is added after the normalized core score.

Freshness retains the existing buckets: 100 through 12 hours, 60 through 24 hours, then 20.

Interactions affect ranking only through their source. Signal weights are useful `+4`, not useful
`-4`, saved `+2`, and opened `+1`. With a neutral prior of 6, the personal source adjustment is:

```text
clamp(-8, 8, weightedSignals / (absoluteWeightedSignals + 6) × 12)
```

There is no direct article-feedback term, inferred taxonomy preference, time decay, or mandatory
user-by-article relevance table. Global source aggregates use the same relative weights for admin
operations; they never disable a source or reorder the public feed.

## Feeds and caches

`GET /feed` is authenticated, localized into calendar-day groups, and supports technology,
interest, source, date, and saved filters. The current feed is flat and does not read retired stream tables. `GET /public/feed` requires the public-content API key
and remains ordered strictly by publication date. `POST /public/feed/preview` is anonymous and
scores a pre-registration selection without creating a user. `latestAvailableDay=true` selects the
newest UTC day with deterministic eligibility before the independent 30-item direction caps and
returns top-level `selectedDate` (`YYYY-MM-DD` or `null`). It is mutually exclusive with explicit
dates and performs no AI calls; explicit dated requests retain the rolling 30-day contract.

Information pages are managed through `/admin/info-pages` and exposed publicly through API-key-only
`GET /info-pages` routes. Their `fullText` is a PostgreSQL `jsonb` Editor.js OutputData object;
list responses omit the content while detail responses include it. Supported blocks are headers
(levels 2–6) and paragraphs with validated safe inline formatting and links. See the
[info-pages API contract and migration notes](src/info-pages/README.md).

`GET /public/feed/statistics` exposes API-key-only rolling pipeline statistics for the last 24
hours: active sources, collected articles, and fully analyzed articles. `POST /public/feed/preview`
returns the same `meta` statistics plus `selectedForRadar`, calculated for the submitted preview
profile; latest mode preserves that `meta` shape and only adds `selectedDate`.

Pre-registration clients can load the read-only API-key catalog from `GET /public/technology-interests`.
Users select or create technology and interest taxonomy through authenticated onboarding; the former
content-stream catalog is no longer exposed as a current API endpoint.
Administrators can also use `POST /admin/technology-interests` to create-or-reuse a technology or
interest: a new entry queues source discovery, while an existing match returns its catalog entry
without queuing duplicate work.

Analyzed articles with a genuinely absent or malformed publication date remain public-eligible for
backward compatibility, but dated articles always sort first. Undated rows use `createdAt DESC`,
then article ID descending, so pagination and cached/uncached ordering remain deterministic.

## Access boundaries and public content

The API has four non-interchangeable access mechanisms:

| Access                        | Endpoints                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| No credentials                | health, registration/verification/login/refresh/logout/password recovery, public preview, opaque redirects, email actions, digest stream pages |
| `X-API-KEY` only              | `GET /articles`, `GET /articles/:id`, `GET /public/feed`                                                                                       |
| User bearer JWT only          | profile/onboarding, taxonomy selection, personal feed, saved articles, feedback, source submission                                             |
| Administrator bearer JWT only | every `/admin/**` route                                                                                                                        |

Public article DTOs contain renderable analysis metadata, source, taxonomy, original and
public-redirect URLs, and separate public-click/personal-open counters. They omit processing,
queue, debug, private scoring, saved, feedback, and identity state. The public feed uses the same
analyzed/quality eligibility and strict publication-date ordering.

Administrator analysis retry uses the article's bounded deterministic BullMQ identity. Retained
completed or failed history is explicitly replaced; an executable retry is prepared before the
article's pending state commits, and a failed PostgreSQL transaction compensates newly prepared
queue work. PostgreSQL and Redis are coordinated recoverably rather than described as one ACID
transaction.

Taxonomy source discovery proposes sources once per taxonomy, without legacy stream keys. It rejects
homepages and individual articles, verifies a reachable RSS/Atom feed or article-section listing and
real article links, and persists verified candidates as enabled `candidate` sources. Those sources use
the existing scheduler, RSS/web ingestion, deduplication, error accounting, and analysis queues.
Source maturity is separate from operational health: direct and pre-existing sources remain active,
while candidates become active after three distinct articles occur in successfully delivered
scheduled Daily digests. Delivery records and observed source-taxonomy coverage are unique,
provenance-bearing facts; previews, resends, feedback, and failed delivery do not promote a source.
A unique request row per taxonomy records lifecycle, attempts, timestamps, and sanitized terminal errors.

Personal links use permanent `GET /r/:uuid` redirects. The first user/article opening increments
the personal counter and opened
source signal once. `GET /go/articles/:articleId` increments the public click counter on every
request without creating user interaction data. Counter increments do not invalidate feed caches.

Redis maintains a version for each user's feed-affecting profile. Profile selection,
timezone-independent feed preferences, or experience-level changes increment the user version.
Old keys expire by TTL without enumerating all users.

## Digests

Daily digests are due every day at 09:00 local time. Weekly digests are due Friday at 14:00 local
time. Times are fixed. The scheduler evaluates users every five minutes with IANA-timezone/DST-safe
local periods.

Daily periods begin at the previous successful daily delivery and are capped at 24 hours. Weekly
periods begin at the previous successful weekly delivery and are capped at seven days. First
digests use those same maximum windows. A unique `(user, type, localPeriod)` identity makes
generation idempotent. Delivery retries resend the stored digest and permanent action UUIDs.

Daily selection sends every eligible publication to one personal batch request and selects up to
the configured limit in each section. There is no arbitrary input-record or byte cap and no silent
candidate dropping or summary truncation. Daily model guidance prefers at most two suitable
Candidate-source publications per section, but runtime validation applies no hard candidate quota;
this does not restrict the input pool. Weekly has its own instruction, reads sent Daily history, and
preserves each article's historical direction.
The batch receives source eligibility, canonical taxonomy names, global classification, full saved
summaries, Protect evidence/actions, publication time, separate profile interests/technologies,
and the exact issue window. Assembly failures persist a terminal `failed` issue and cannot send an
empty failure email or trigger another model request on same-period reuse.

Daily email renders Discover and Protect sections plus a `/radar` View all link. Both email types
render one description paragraph, tracked title/publication/Open links, and
permanent JWT-free Save, Useful, and Not useful actions. Temporary UUID digest-stream pages expose
only selected articles and actions, never profile data. Digest statistics are immutable generation
snapshots.

New digest emails contain only the Discover and Protect sections, in that order, plus the `/radar`
View all link. Historical sent-digest stream-page records are retained inside immutable archive
payloads for existing data but are not rendered as current email stream links.

Interactive saved-article management is separate and requires a normal-user JWT:
`POST /saved-articles/:articleId`, `DELETE /saved-articles/:articleId`, and
`GET /saved-articles`. Digest emails use `GET /email-action/:id` with a permanent opaque UUID;
there is no user ID or reusable authentication secret in the URL. It returns an empty, uncached
HTTP 301 to configured `FRONT_APP_URL/radar` with `emailAction=save|useful|not_useful|error`;
`FRONT_APP_URL` must be an absolute HTTP(S) portal origin without credentials, path, query, or fragment.

## Source health and administration

Sources are `active`, `degraded`, or `disabled`. Three consecutive failed logical ingestion jobs
degrade an active source; three more disable it. Internal HTTP retries count as one logical attempt.
Success resets failures and restores active status. Disabled sources require admin recovery.

Administrators are not users. They authenticate through `/admin/auth/*` with a separate audience,
subject type, token version, strategy, and guard. All dashboard routes live under `/admin/**` and
the typed operational overview is available at `GET /admin/dashboard/overview`; queue state counts
are available at `GET /admin/jobs/summary` alongside the paginated failed-job endpoint.
provide paginated operations for users, articles, taxonomy, sources, candidates, coverage,
digests, interactions, and safe queue actions. API keys and user JWTs cannot authorize them.
Administrator digest triggers create stored preview deliveries using a target user's profile but
send only to the triggering administrator; preview delivery and resend never change the target
user's scheduled digest period.
`POST /admin/digests/replay-workweek` replays a completed Monday-Friday calendar window in the
target user's timezone and sends five dated Daily previews plus a Friday Weekly preview only to
the authenticated administrator. The replay is idempotent and does not create scheduled delivery
facts.
For a single arbitrary completed day, administrators can use `POST /admin/digests/replay-daily`
with a real, non-future local date; the Friday workweek route remains the six-email replay path.
The existing `POST /admin/digests/trigger` also accepts an optional `date`: dated Daily previews
use the selected user's completed local day, while dated Weekly previews require a completed
Friday and use the normal Friday 14:00 local window plus actually sent Daily history. The Weekly
path creates one preview and does not replay Daily issues. The authenticated administrator is
always the recipient. Repeated dated requests reuse the snapshot; `queued:false` identifies a
reused SENT snapshot, while `status` preserves empty, failed, and provider-error outcomes.
Users never receive a global source-list endpoint. Users, sources, and articles are soft-deleted;
reference catalogs and business history are retained.

## Configuration

Copy `.env.example` to `.env`. Important values include PostgreSQL/Redis connectivity,
`OPENAI_API_KEY`, `RESEND_API_KEY`, JWT secrets, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and:

```dotenv
TECHNICAL_HISTORY_RETENTION_DAYS=30
```

The admin bootstrap and legacy-user migration are idempotent. Runtime user configuration comes
only from the database; the legacy manifest is a one-time migration input.

The explicit legacy-user sync is data-preserving for an existing account: it keeps verification,
onboarding completion, timezone, and existing taxonomy selections. The checked-in manifest adds
the deterministic `Backend engineering` interest only when the account has no interest selection;
the public onboarding contract still requires at least one technology and one interest.

## Development

```bash
npm ci
npm run migration:run
npm run seed:sources:sync
npm run seed:legacy-user:sync
npm run start:dev
```

Verification:

```bash
npm test -- --runInBand
npm run test:e2e
npm run lint
npx tsc --noEmit
npm run build
```

Production startup after building:

```bash
npm run migration:run:prod
npm run start:prod
```

The migration is self-contained: it retags historical `default_user` interaction rows and bootstraps
the legacy user/catalog without Redis, queues, AI, or external requests. Run the source-sync command
only for a later manifest update; run the legacy-user sync only as an explicit repair for an older
database that predates this migration behavior.
