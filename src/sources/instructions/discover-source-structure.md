# Identify publication links on a listing page

## Task

Use the supplied page snapshot to identify one way to extract links to its publications. Publications can be engineering articles, security advisories, incident reports, or releases, including GitHub Releases.

The snapshot contains the page URL, title, headings, discovered feed and sitemap links, JSON-LD and HTML fragments, candidate links, and a summary of the failed extraction attempts.

## Extraction strategy

- Choose `cheerio` when the HTML contains publication links and supports a CSS selector for them.
- Choose `playwright` when the snapshot indicates that JavaScript rendering is needed and supports a CSS selector to try on the rendered page.
- Set `articleLinkSelector` to that CSS selector.
- Leave `entryUrls` empty to use the current page. Include an alternative publication-listing URL only when it appears in the snapshot and clearly contains the relevant listing.
- Exclude navigation, pagination, advertising, and unrelated destinations. Do not invent markup, selectors, or URLs unsupported by the snapshot.

## Response

Return only JSON with `method`, `articleLinkSelector`, `entryUrls`, and `reasoning`. Explain the choice in one sentence.

When the snapshot supports a strategy:

```json
{
  "method": "cheerio",
  "articleLinkSelector": "article h2 a",
  "entryUrls": [],
  "reasoning": "The supplied HTML contains publication links inside article headings."
}
```

When the snapshot does not support a strategy:

```json
{
  "method": null,
  "articleLinkSelector": null,
  "entryUrls": [],
  "reasoning": "The supplied snapshot does not provide enough evidence to identify publication links."
}
```
