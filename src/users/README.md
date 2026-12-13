# Users and profiles

## Purpose and architecture

This module owns normal-user persistence, profiles, onboarding, and user-scoped taxonomy selection. Controllers delegate reads to `UserQueryService`, mutations to `UserCommandService`, and
onboarding replacement to `OnboardingService`.

## Data and flow

`User` is the account/profile aggregate; taxonomy links live in the taxonomy module.
Onboarding requires a browser timezone plus at least one technology and one interest. It resolves
catalog inputs, replaces the user's taxonomy links, updates the profile, and invalidates the user's
feed version only when effective feed configuration changes. Legacy stream and level fields are no longer onboarding inputs.

## Invariants and extension

Verified email plus completed onboarding is required for feeds and scheduled digests. Taxonomy
selection has no five-item cap. New taxonomy saves are independent from background source-discovery
quota or queue availability; discovery intent is deferred and recoverable when needed. Add settings
through validated DTOs and classify whether a field affects feed cache identity before invalidating it.
