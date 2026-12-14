# Backend API and developer contract

The generated OpenAPI document is served by the NestJS application at `/api` in non-production
configuration. The route inventory below is the stable developer map; DTOs and guards remain the
source of truth for exact fields and validation.

## User and public routes

- `/auth/*`: register, verify/resend email, login, refresh, logout, password recovery/reset/change.
- `/users/me`: profile, timezone and GitHub URL; `/users/me/onboarding` replaces technology and
  interest selections and requires an IANA timezone plus at least one of each.
- `/feed`, `/feed/statistics`: authenticated personalized feed and rolling pipeline statistics.
- `/public/feed`, `/public/feed/statistics`, `/public/feed/preview`: API-key public feed, stats and
  anonymous preview. `/public/technology-interests` is the read-only catalog.
- `/saved-articles`, `/articles`, `/r/:uuid`, `/go/articles/:articleId`, `/email-action/:id`:
  saved items, public article reads, permanent tracking redirects and JWT-free email actions.
- `/source-discovery/sources`: authenticated URL submission. Candidate verification accepts validated
  RSS/Atom feeds or article sections. Technology discovery may create operational GitHub Release and
  advisory/vulnerability sources; these expose `role: operational` and Protect-only direction eligibility.
- `/digest-archive` and `/digest-archive/:id`: the authenticated user's immutable sent history.

Paginated responses use `{ data, meta: { total, page, limit, totalPages } }`. Feed and public-preview
items expose the resolved `direction`; live digest items expose `scoreBreakdown` with `direction`,
raw taxonomy scores, and explicit quality/taxonomy/freshness contributions. The breakdown follows
Discover `(0.25Q + 0.20I + 0.10F) / 0.55 + A` or Protect
`(0.25Q + 0.25T + 0.10F) / 0.60 + A`; the irrelevant taxonomy contribution is zero. Public DTOs
omit queue, private scoring and identity state beyond these ranking fields. Email actions use opaque
permanent UUIDs and do not expose user IDs.

Sent archive payloads are immutable snapshots. The forward complexity-scoring migration removes the
live analysis column/enum and `complexityMatch` from live digest JSON, but does not rewrite historical
archive rows or historical migrations.

Digest Protect classification requires exact selected-technology alignment plus source-grounded
evidence of a concrete issue or defensive practice. Interest-scoped, vendor-scoped, broad-ecosystem,
and merely related-technology evidence is not sufficient. Persisted source-verified Protect evidence
may be reused verbatim after the full stored article is checked, even when it is outside a bounded
preview.

## Administrator routes

Administrator JWTs use a separate strategy and audience. `/admin/auth/*` handles login/logout/password;
`/admin/dashboard/overview` is the operational overview. `/admin/jobs/summary`, `/admin/jobs`,
`/admin/jobs/failed` and `/admin/jobs/:queue/:jobId` expose safe queue inspection/cancellation.
Admin list/detail APIs cover users, articles, taxonomy, sources, candidates, source coverage and
promotion evidence, interactions, digests, digest archive, and info pages. Digest `trigger` creates
a stored preview delivery; `resend` reuses the stored issue and never creates promotion evidence.

## Developer conventions

Keep controllers thin, inject TypeORM repositories directly, keep domain code under its module, and
reuse `HttpService`, guards, `@CurrentUser()`, Redis/feed-cache invalidation and shared retry/error
mapping. Add a migration for every schema change; do not enable synchronization. Use the focused
Jest suite first, then `npm run build`, `npm run lint`, and the relevant Compose smoke when runtime
wiring changes.
