# Digests

## Purpose and architecture

Digests reuse feed eligibility and deterministic scoring. `DigestSweepService` finds due users,
`DigestBootstrapService` and the personal builder persist immutable content/actions/statistics, and
`DigestProcessor` delivers stored content through `MailService`.

## Schedule and queue flow

Daily delivery is every calendar day at 09:00 local; weekly is Friday at 14:00 and contains up to
six Discover and six Protect publications from successfully delivered Daily issues in the fixed
Friday-to-Friday half-open window. The five-minute scheduler enqueues both types for every verified,
onboarded user. Delivery retries reuse the same digest and permanent action identifiers.

## Invariants and extension

Email verification and completed onboarding are mandatory; legacy opt-in fields remain for the UI
migration but do not gate scheduled delivery. A successful scheduled send writes one immutable
delivery fact with its recipient and first-success timestamp, so previews, failures, and resends do
not create additional Weekly eligibility events. Empty Weekly results are sent as a clear empty issue.
`APP_URL` must be reachable by recipients. Extend rendering without changing stored selection identity.

Protect classification is strict: a publication must contain source-grounded evidence for a concrete
issue or defensive practice affecting one exact technology selected by the user. Interest-only,
vendor-only, broad-ecosystem, or related-technology matches do not qualify. When persisted
source-verified Protect evidence exists, classification may reuse an exact non-empty excerpt from the
stored article, including evidence outside a bounded preview, while still requiring the exact
source-corpus check.

## Immutable sent archive

Migration `1797000100000-ArchiveSentDigests` copies every sent issue into `digest_archives` before
the live digest graph or legacy article memberships are retired. It stores the exact subject,
intro, HTML/text bodies, ordered items, directions, source/article/analysis snapshots, legacy page labels and legacy taxonomy memberships without foreign keys to mutable tables. Authenticated users
can read their own history through `GET /digest-archive` and `GET /digest-archive/:id`; there are no write routes for the archive. The live digest API exposes only Discover/Protect items;
legacy stream-page data is available only in the archive payload.

Administrators can read the same immutable snapshots across all users through the protected
`GET /admin/digest-archive` and `GET /admin/digest-archive/:id` endpoints. The detail endpoint
returns the stored HTML/text bodies and archived item payload without rebuilding or mutating it.

## Administrator workweek replay

`POST /admin/digests/replay-workweek` accepts a target `userId` and a Friday date. It creates
idempotent administrator-preview snapshots for the preceding Monday through Friday using exact
local-midnight-to-next-midnight windows in that user's timezone, then creates the Friday Weekly
preview from those five Daily snapshots. All six queued messages are addressed only to the
authenticated administrator; the target user's email, scheduled periods, and delivery facts are
never changed. Empty Daily previews are still rendered and sent with an explicit administrator
preview label. The normal scheduler continues to use its rolling and Monday catch-up windows.
For one arbitrary completed day, use `POST /admin/digests/replay-daily` with `userId` and a
non-future local `date`; the same administrator-only recipient and idempotency rules apply.
