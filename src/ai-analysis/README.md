# AI analysis

## Purpose and architecture

Article enrichment is one global BullMQ analysis stage. `AiAnalysisService` loads the required
Markdown instruction, sends one structured request, validates the result, persists the explicit
classification (`discover`, `protect`, `both`, or `rejected`), and replaces taxonomy links in the
same transaction. The provider SDK has no retries and the analysis job has one attempt.

A valid negative result is terminal and remains persisted, including `isEnglish: false` or a global
`rejected` classification. A completed negative result is not re-requested on later queue delivery;
explicit invalidation is the only reanalysis trigger. Malformed, timeout, rate-limit, and other
provider failures are terminal failures rather than semantic repair loops.

## Input and context fallback

The initial request contains `{ article: { title, text, url, publishedAt }, taxonomy: { technologies,
interests }, contentTruncated: false }`. Article text is sent in full without an arbitrary normal
length cap. Only an actual provider `context_length_exceeded` response may trigger one technical
fallback request: a longest fitting contiguous prefix is selected with `contentTruncated: true`,
using the reported model limit (or the configured Luna limit), a conservative UTF-8 byte budget
(one byte per token upper bound, not an exact tokenizer), and reserved space for the system instruction, output, and wrapper margin. This is conservative fitting, not a
tokenizer or a semantic repair; metadata that cannot fit fails explicitly.

Protect output must name a catalog technology, include it in `technologySignals`, and contain
source-supported explanations. Evidence and actions may be paraphrased; the application does not
compare their wording with the source or discard them for textual differences. Source eligibility
and user/profile matching remain downstream digest/feed concerns; global classification is independent
of an individual user.

Before paid analysis, whitespace-only raw content falls back to a nonempty feed summary. The selected original text is passed unchanged. If neither contains text, the article becomes `FAILED` without a provider request. Completed, noninvalidated analyses remain reusable without a new call even when the stored input body is absent. This presence check does not impose a minimum article length.
