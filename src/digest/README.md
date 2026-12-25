# Digests

## Purpose and architecture

Digests reuse feed eligibility and deterministic scoring. `DigestSweepService` finds due users,
`DigestBootstrapService` and the personal builder persist immutable content/actions/statistics, and
`DigestProcessor` delivers stored content through `MailService`.

## Schedule and queue flow

Daily delivery is Monday through Friday at 09:00 local; weekly is Friday at 14:00 and contains up to
six Discover and six Protect publications from successfully delivered Daily issues in the fixed
Friday-to-Friday half-open window. The five-minute scheduler enqueues Daily only on Monday-Friday and
Weekly only on Friday for every verified, onboarded user. Queued scheduled jobs also re-check the
local delivery weekday before building and immediately before mailing; a delayed weekend job is
recorded as a valid skipped outcome and never invokes the model or mail provider. Administrator
previews and replays use a separate delivery mode and are not blocked by this guard. Delivery
retries reuse the same digest and permanent action identifiers.
The scheduled BullMQ job has one attempt. Scheduled Weekly assembly has one additional retry for
an OpenAI transport or timeout failure, using the identical request after a bounded one-second
delay. Each OpenAI request has a 60-second timeout; a persistent transport failure is terminal and
is stored as a failed issue. Daily assembly, administrator previews, malformed or empty responses,
and mail delivery do not use this provider retry. A successful recovery still produces one
persisted digest and one email. Other recovery remains available through the explicit replay/resend
operations rather than an implicit new scheduled job.

## Invariants and extension

Email verification and completed onboarding are mandatory; legacy opt-in fields remain for the UI
migration but do not gate scheduled delivery. A successful scheduled send writes one immutable
delivery fact with its recipient and first-success timestamp, so previews, failures, and resends do
not create additional Weekly eligibility events. Empty Weekly results are sent as a clear empty issue.
`APP_URL` must be reachable by recipients. Extend rendering without changing stored selection identity.

Protect classification is strict: a publication must contain source-grounded evidence for a concrete
issue or defensive practice affecting one exact technology selected by the user. Interest-only,
vendor-only, broad-ecosystem, or related-technology matches do not qualify. Persisted Protect explanations are passed to selection as article analysis. They may be accurate
paraphrases; the application does not require quotations or source-string matches.

## Personal batch contract

Personalization uses one batch model request per user and issue, with no per-user article classifier.
The batch receives every deterministic eligible publication after feed/digest filtering, together
with the stored global analysis, profile, source provenance, issue window, and historical Weekly
direction. It does not truncate article summaries, cap the input, pre-drop candidates, or silently
rebalance input. An empty pool makes zero provider requests.

For the provider request only, each candidate is copied with a zero-based `candidateIndex`. The
selection response uses a strict structured-output schema containing bounded integer index arrays,
with the existing independent section limits. The service maps those indexes back to the original
opaque article UUIDs from the same request snapshot; the canonical UUID response, builder, storage,
and public contracts remain unchanged. This prevents UUID copying or transposition errors without
fuzzy matching or UUID mutation. See the provider's [structured outputs documentation](https://developers.openai.com/api/docs/guides/structured-outputs).

Mapped selections are validated against the supplied set, independent section limits, and exact
source and technology rules. Daily model guidance prefers at most two candidate-source publications
per section, but runtime validation applies no hard candidate quota. Weekly keeps its historical
direction and has no extra candidate quota. A provider/API error or malformed response is an
explicit terminal failure, not a synthetic successful empty result; there is no repair request or
input cap. SDK retries are disabled. The only provider retry is the one-second same-request retry
for scheduled Weekly transport/timeout failures described above; malformed responses remain
terminal. The BullMQ job still has one attempt.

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

`POST /admin/digests/trigger` keeps its original behavior when `date` is omitted. When the
optional `date` (`YYYY-MM-DD`) is supplied, the authenticated administrator remains the only
recipient; `userId` supplies the profile, taxonomy, and timezone used for selection. A dated
Daily requires a completed local calendar day and uses exact local-midnight boundaries. A dated
Weekly requires a completed Friday and uses the normal Friday 14:00 local window, including DST
offset changes; it reads only actually sent Daily delivery history and never replays Daily issues.
The response remains `{ accepted, digestId }` compatible and adds `status`, `queued`, and `reused`:
`queued:false` is returned when an existing SENT, skipped-empty, or FAILED snapshot is reused, so a
response does not falsely imply a new queue job. A reused FAILED snapshot always returns
`accepted:false, queued:false`, including when rendered bodies are present. Dated requests are
idempotent and serialized per administrator, user, type, and date. Empty, failed, and
malformed/provider outcomes remain distinct in the stored digest status; this endpoint adds no
model retry.

`POST /admin/digests/replay-workweek` accepts a target `userId` and a Friday date. It creates
idempotent administrator-preview snapshots for the preceding Monday through Friday using exact
local-midnight-to-next-midnight windows in that user's timezone, then creates the Friday Weekly
preview from those five Daily snapshots. All six queued messages are addressed only to the
authenticated administrator; the target user's email, scheduled periods, and delivery facts are
never changed. Empty Daily previews are still rendered and sent with an explicit administrator
preview label. The normal scheduler continues to use its rolling and Monday catch-up windows.
For one arbitrary completed day, use `POST /admin/digests/replay-daily` with `userId` and a
non-future local `date`; the same administrator-only recipient and idempotency rules apply.

Scheduled Daily coverage uses the preceding sent scheduled issue's `periodEnd`, ordered by coverage end, rather than its mail-delivery `sentAt`. Only a coverage end inside the current window can narrow that window; later/future coverage is ignored. A delayed delivery therefore does not create an uncovered interval. Explicit replay windows and Monday delivered-ID exclusion keep their existing behavior.
