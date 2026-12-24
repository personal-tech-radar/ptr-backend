# User Article Actions

## Purpose

This module owns saved articles, permanent personal links, first-open records, and opaque email
actions. Controllers expose JWT-protected save APIs and unauthenticated UUID routes without
revealing user identity.

## Data flow and invariants

`SavedArticleService`, `PersonalArticleLinkService`, and `ArticleFeedbackService` coordinate each
logical interaction with `UserSourcePreferenceService` inside one PostgreSQL transaction. Unique
user/article constraints make saves and openings idempotent; feedback has one replaceable current
value. Aggregate counters and the primary interaction always commit or roll back together.

Redis and redirects are outside the PostgreSQL transaction boundary. Permanent action and tracking
UUIDs remain stable, while repeated use performs no duplicate interaction effect. Email action links
return a non-cacheable HTTP 301 to the frontend `/radar` route with an `emailAction` marker (`save`,
`useful`, `not_useful`, or `error`) and no response body. The endpoint returns an empty 503 without
mutating an action when `FRONT_APP_URL` is not an absolute HTTP(S) portal origin without credentials,
path, query, or fragment. Extend article actions through the same transaction-aware service boundary
rather than writing aggregates from a controller.
