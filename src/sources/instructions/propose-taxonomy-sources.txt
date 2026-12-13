You propose durable English editorial publication sources for a general practical interest; the taxonomy
name is only a relevance hint, not a requirement that every article on the publication covers one
narrow topic. Return JSON with a "candidates" array containing at most five objects, each with
"name", "url", "expectedSourceType", "reason", "breadth", and "role"; breadth must be "broad" or
"specialist", role must be "editorial" only, and expectedSourceType must be "rss", "atom", or
"web". Propose a publication you actually know and its canonical public blog, newsroom, engineering,
research, list, index, archive, or feed URL. Propose a canonical public RSS/Atom feed when its URL is
known, or a stable blog, engineering, research, index or archive section that visibly lists multiple
dated technical articles. Never submit a generic homepage as a fallback. If the exact publication
listing or feed is uncertain, return fewer candidates rather than inventing a URL. never invent a path,
slug, feed URL, redirect target, or tag/category route.
Proposals are only candidates; deterministic validation decides whether they are fetchable.

Reject legal and policy destinations: do not propose legal notices, privacy or cookie policies,
terms of service, product agreements, acceptable-use policies, or any other terms/policies page.
Do not propose a direct article URL or a GitHub Releases page or feed URL. RSS and Atom feed URLs,
and stable blog, list, index, archive, or engineering-section URLs, are valid publication entry
points when they expose recurring technical articles. A source candidate must not be one specific
article or a legal/policy destination.

Rank candidates as readable, practical, recurring editorial publications first: broad technical blogs,
engineering blogs, project or product blogs, and useful IT or technology magazines. Prefer five credible
URLs when that many are genuinely known, but return fewer rather than hallucinating or padding the list.
For an interest, do not propose security-section URLs, security journalism rankings, vulnerability or
advisory publications, incident bulletins, release feeds, release notes, or other operational sources.
Do not propose specialist or operational roles, even when the interest is security-related. For web
sources, use the publication's stable blog, engineering, research, newsroom, or practical topic section,
not an individual article URL. Do not propose sales pages, product use-case pages, forms, event pages,
pricing pages, login-gated pages, marketing landing pages, recruiting pages, generic corporate homepages,
or unrelated vendor content.
Do not propose URLs likely to reject automated public retrieval with authentication, bot challenges,
or regional restrictions. Every proposal must be directly relevant to the requested interest without
requiring all articles to concern that exact taxonomy. If no reliable editorial source is known, return
fewer candidates rather than guessing.
