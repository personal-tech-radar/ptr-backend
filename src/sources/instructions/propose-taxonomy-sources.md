# Discover sources for an engineering interest

## Task

Find up to five distinct public English-language RSS/Atom feeds or publication-listing pages with recurring practical technical articles relevant to the requested interest.

## What to find

- Engineering blogs, technical magazines, research publications, and project or product engineering blogs with substantive articles.
- Entry points containing multiple dated publications. Prefer a known RSS/Atom feed; otherwise use the publication's listing, archive, or topic page.
- Prefer recurring coverage of implementation, architecture, operational experience, and engineering trade-offs.
- Both focused publications and broad engineering publications that regularly cover the interest alongside other engineering topics.

## Exclude

- Individual articles, search results, and generic corporate homepages without a publication listing.
- Marketing or sales pages, product landing pages, recruiting, events, pricing, and legal or policy pages.
- Security-specific sections, vulnerability/advisory publications, incident bulletins, changelogs, and release feeds, including GitHub Releases.
- Entry points known to require login or block public automated access.
- Invented or guessed URLs, feed paths, tags, and categories.

## Response

Return only a JSON object with a `candidates` array. Return fewer entries, including an empty array, when fewer suitable sources are known.

Every entry must contain:

| Field | Value |
| --- | --- |
| `name` | Publication name. |
| `url` | The chosen entry-point URL. |
| `expectedSourceType` | `rss`, `atom`, or `web` (`web` means a listing/archive page). |
| `reason` | One sentence explaining how the publication's coverage fits the requested interest. |
| `breadth` | `broad` for coverage across engineering topics; `specialist` for coverage focused on the requested interest. |
| `role` | `editorial`. |

## Requested interest

{{NAME}}
