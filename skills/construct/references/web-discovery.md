# Web discovery — layered & keyless

The `market` angle (and the `web` drill) find and ground pages from the open web
— competitors, positioning, pricing, reviews. Discovery is **layered and
entirely keyless/free**; `construct` uses whatever is available, in order.
Fetching and text extraction of the chosen URLs is always done by the script.

Two separate steps, worth keeping apart: **discovery** picks the URLs (this
page), **extraction** turns a page into text (the last section).

## The layers (`--web-engine auto`, the default)

1. **SearXNG (local, Docker).** If a SearXNG instance is reachable (default
   `http://localhost:8888`, override with `CONSTRUCT_SEARXNG`), it's queried over
   HTTP (`/search?format=json`). Self-hosted metasearch, no key, nothing leaves
   the machine. Brought up by `construct semantic up` (see `semantic-setup.md`).
2. **Public keyless engines (no Docker).** DuckDuckGo, then DuckDuckGo Lite,
   then Mojeek: the first one that serves a result page wins, and an empty result
   page is an answer. They often refuse automated clients; an engine that did is
   named, left alone for five minutes, and never reported as "no results".
   `CONSTRUCT_ENGINES=<list|off>` narrows or disables this layer.
3. **The agent's built-in web search (host).** If neither keyless engine returns
   results, the angle emits a note telling you to use your host's built-in **web
   search** tool to find
   URLs, then ground them by pinning the pages into a `research` re-run (the
   `web` drill only prints — `research --url` is what persists to the dossier):
   ```
   node scripts/construct.mjs research --out <run> --url <url1,url2,...>
   ```

## Pinning an engine

`--web-engine searxng|ddg|host|firecrawl|auto`:
- `searxng` — only the local instance (errors with a hint if it's down).
- `ddg` — only DuckDuckGo (HTML, then Lite).
- `host` — skip keyless discovery; just emit the web-search hint (use when you
  want to drive discovery yourself with the agent's built-in web search and feed
  `--url`). `claude` is still accepted as a deprecated alias of `host`.
- `firecrawl` — Firecrawl's own `/search` (keyless too: it cascades to the
  `searxng` container, then to DuckDuckGo, internally). **Explicit only** — it
  rides on the heavy `extract` Docker profile, so `auto` never probes it. Worth
  pinning when the extraction stack is already up.
- `auto` (default) — SearXNG → DuckDuckGo → DuckDuckGo Lite → Mojeek → host
  web-search hint.

## An outage is not an empty web

Whatever could not be asked (an engine that refused, a rate-limited API, a clone
that failed, a page you named that could not be read, everything under
`--offline`) is listed on stderr as `not searched:`, at the top of `EVIDENCE.md`
as **Incomplete**, in `meta.json` as `unavailable`, and the command exits 3. When
nothing answered at all, `research` leaves the previous dossier untouched. Then
write "not searched", never "no competitor" or "no prior
art", and retry or pin pages found with your own web search.

## Grounding specific pages

You can always ground exact pages without discovery — useful after your own
web search. **Two different commands, and only one of them grounds:**

```
# INSPECT — fetches, extracts, prints to stdout. Persists NOTHING.
node scripts/construct.mjs web --out <run> --q "<focus>" --url https://a.com,https://b.com

# GROUND — pins the pages into the dossier with real [E#] ids you can cite.
node scripts/construct.mjs research --out <run> --angles market,oss,tech --url https://a.com,https://b.com
```

The drill is for reading a page before deciding it is worth grounding; the
`research` re-run is what makes it citable. Pinned pages are never dropped by
the per-source budget — if the budget has to cut, it cuts discovery and names
the cut in the dossier notes.

`web --url` also accepts `--source <market|docs|oss|so|issue|pr>` to file the
printed excerpts under a different evidence kind (a vendor's docs page read
through the web drill, say). It changes the classification, not the fact that
the drill only prints.

## Extraction — what a fetched page becomes

Discovery chooses URLs; extraction turns each one into the text the dossier
excerpts. Two extractors exist, and the choice is automatic.

1. **Built-in (always available).** A regex HTML stripper: drops
   script/style/nav/footer, turns block tags into newlines, decodes entities,
   then removes cookie/consent banner lines. Zero-dependency and fast, but it has
   **no main-content detection** — sidebars and related-links rails survive — and
   a *client*-rendered page yields nothing, because its prose was never in the
   HTML. (Server-rendered docs sites, which is most of them, it handles fine.)
2. **Firecrawl (when the `extract` stack is up).** Fetches with a real browser
   and returns main-content markdown. Keyless, self-hosted, started by
   `construct firecrawl up` (see `semantic-setup.md`). No flag turns it on: it is
   used whenever `http://localhost:3002` answers.

**What Firecrawl actually buys, measured** — 14 varied documentation pages,
self-hosted, against the built-in extractor: median **235 ms → 693 ms** per page
(**≈3× slower**) for **~30 % fewer** navigation-chrome markers overall. The
average hides the shape: 3 of 13 pages improved clearly, 9 were unchanged, 1 got
slightly worse. Where it wins it wins big — nav preambles of 10, 13 and 29 lines
collapsing to 0 — and it wins outright on the pages the built-in extractor cannot
read at all: client-rendered SPAs, consent walls, anti-bot interstitials. Bring
the stack up when a source is fighting you; it is not free speed on every fetch.

The fallback is total and quiet. A stack that isn't running costs one refused
connection per process, and pages extract exactly as they did before. A stack
that *is* running but can't render one page falls that page back to the built-in
extractor and names it in the dossier notes. Override the address — or force the
built-in path — with `--firecrawl <url>` / `--firecrawl off`
(`CONSTRUCT_FIRECRAWL`).

Cached pages record which extractor produced them, so switching the stack on or
off never serves you the other one's text: a native body is re-fetched through
Firecrawl and vice versa, instead of shadowing it for the cache's week-long TTL.

## StackOverflow

Handled by the `tech` angle / `so` drill via the keyless StackExchange API — see
`provider-apis.md`.
