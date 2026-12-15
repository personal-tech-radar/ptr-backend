# Discover sources for a technology

## Task

Find up to five distinct public English-language RSS/Atom feeds or publication/advisory/release listing pages covering the exact requested technology.

## What to find

Each entry point must contain multiple dated articles, advisories, or releases. Prefer a known RSS/Atom feed; otherwise use the corresponding listing page. Cover these source categories when suitable sources are known:

1. **Official advisories and release streams:** security bulletins, incident bulletins, project release feeds, and GitHub Releases for the technology's official repository. Role: `operational`. Use: Protect only.
2. **Independent vulnerability-specialist publications:** reporting on vulnerabilities affecting this technology, through an established technology-specific feed, tag, category, or topic page. Role: `specialist`. Use: prefer Protect; engineering practices can also serve Discover.
3. **Engineering publications:** official engineering/project blogs and technical publications with substantive coverage of the technology. Role: `editorial`. Use: Discover and Protect, according to article content.

## Exclude

- Individual articles, individual release pages, search results, and generic corporate or repository homepages without a publication/release listing.
- Marketing or sales pages, product landing pages, recruiting, events, pricing, and legal or policy pages.
- Generic security/news homepages or search queries presented as technology-specific specialist coverage without a scoped feed or section.
- Entry points known to require login or block public automated access.
- Invented or guessed URLs, feed paths, tags, and categories.

## Response

Return only a JSON object with a `candidates` array. Return fewer entries, including an empty array, when fewer suitable sources are known.

Every entry must contain:

| Field | Value |
| --- | --- |
| `name` | Publication or official release/advisory source name. |
| `url` | The chosen entry-point URL. |
| `expectedSourceType` | `rss`, `atom`, or `web` (`web` means a listing/archive page). |
| `reason` | One sentence identifying the source's coverage of the requested technology. |
| `breadth` | `broad` for coverage across technologies; `specialist` for coverage focused on this technology. |
| `role` | The role defined for the source category above. |

## Requested technology

{{NAME}}
