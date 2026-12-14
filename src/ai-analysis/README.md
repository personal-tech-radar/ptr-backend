# AI analysis

## Purpose and architecture

Analysis is global and two-stage. `AiAnalysisService` owns provider calls and persistence while the
processor owns BullMQ execution, retry state, metrics, and sanitized terminal failures.

## Data flow

Pre-analysis receives the current taxonomy and decides only whether processing continues. Full analysis
stores quality, a stable readable `displayHeadline`, short and long summaries, the canonical
`affectedTechnology`, structured grounded `protectContent`, and taxonomy links in `ArticleAnalysis`
and related link entities. Complexity/difficulty and user experience level are not active analysis
fields or scoring inputs.

## Invariants and extension

Skipped articles remain for audit and deduplication. One effective analysis row exists per article;
provider credentials never enter logs or failed-job history. Personalization never invokes an LLM.
Add provider behavior behind the existing structured parsing and sanitization boundary.

Production OpenAI calls use the single `OPENAI_MODEL` setting, defaulting to `gpt-6-luna`, with
`OPENAI_REASONING_EFFORT` (default `medium`; supported values `low`, `medium`, and `high`). Shared response guards reject non-`stop`, empty, or invalid-JSON
completions; callers apply their existing deterministic fallback or propagate the provider error.

## Enrichment rules

The model receives the current global taxonomy catalog and article content when available. Technology
and interest signals resolve to canonical catalog entries or aliases; bounded similarity only matches
near spellings and never creates a taxonomy entry during analysis. `shortSummary` is used in lists and
digests. `longSummary` is a grounded, search-friendly three-paragraph explanation for article pages.
`protectContent` is nullable and contains only source-grounded evidence and action guidance; clients
omit the section when it is null or has no evidence. Technology presentation uses the canonical
taxonomy name after alias resolution, never an arbitrary model synonym.
The migration that introduced `longSummary` backfilled existing short summaries.

Articles without a trustworthy publication date, or older than the 168-hour (one-week) analysis
window, remain stored for deduplication and audit but are not sent to full analysis. A publication
exactly at the cutoff is admitted; future-dated publications remain skipped.

Pre-analysis also requires the source article to be primarily English. Non-English articles are
retained with a `non_english` pre-screen reason and `skipped` status; they never consume full-analysis
work or appear in feeds and digests.
