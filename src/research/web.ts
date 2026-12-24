import type { RawItem, SourceKind, WebEngine } from "../types.js";
import { SEARXNG_TIMEOUT_MS, DDG_TIMEOUT_MS, FETCH_CONCURRENCY } from "../config.js";
import { keylessEngines, searchViaKeyless, type KeylessEngine } from "../engine.js";
import { getUnlessOffline, cachedFetchAndExtract, excerptsFromText } from "./fetch.js";
import { isOffline, OFFLINE_NOTE } from "./cache.js";
import { firecrawlBase, resetFirecrawlProbe, searchViaFirecrawl } from "./firecrawl.js";
import { pool } from "./pool.js";
import { resetRepositorySearch, searchRepositories } from "../providers/github.js";

const SEARXNG_BASE = process.env.CONSTRUCT_SEARXNG || "http://localhost:8888";

// Discovery via a LOCAL SearXNG instance (keyless, self-hosted, brought up by
// `construct semantic up`). Returns null when unreachable so we fall through.
// SearXNG answers 200 with an EMPTY result list when its own upstreams have
// throttled it, naming them in `unresponsive_engines` rather than failing. Those
// names are carried out so a rate-limited instance is not reported as a query
// with no hits — the first is transient and worth retrying, the second is not.
let searxngThrottled: string[] = [];

async function viaSearxng(query: string, n: number): Promise<string[] | null> {
  const url = `${SEARXNG_BASE.replace(/\/$/, "")}/search?q=${encodeURIComponent(query)}&format=json`;
  // Local instance: a refused connection won't heal in 300ms — don't retry.
  const r = await getUnlessOffline(url, { accept: "application/json", timeoutMs: SEARXNG_TIMEOUT_MS, retries: 0 });
  if (!r.ok) return null;
  try {
    const data = JSON.parse(r.body);
    // `[["brave","Suspended: too many requests"],["duckduckgo","CAPTCHA"],…]`
    searxngThrottled = (Array.isArray(data.unresponsive_engines) ? data.unresponsive_engines : [])
      .map((u: any) => (Array.isArray(u) ? (u[1] ? `${u[0]} (${u[1]})` : String(u[0])) : String(u)))
      .filter(Boolean);
    const urls = (data.results ?? []).map((x: any) => x.url).filter(Boolean);
    return urls.slice(0, n);
  } catch {
    return null;
  }
}

const ENGINE_LABEL: Record<KeylessEngine, string> = { ddg: "duckduckgo", ddglite: "duckduckgo-lite", mojeek: "mojeek" };

// A local SearXNG that refused one connection will refuse the next: probing it
// again for every query bought nothing and cost a round-trip each time (five per
// run, once per discovery call). Remember the verdict for the process.
let searxngDown = false;
// Same one-way latch for Firecrawl's /search. It is only ever consulted when the
// caller pinned `--web-engine firecrawl`, but a pinned engine is still queried
// once per angle — and an absent container answers the same way every time.
let firecrawlDown = false;
// And for a public engine that turned this client away: asking it again for the
// next technology only extends the block. It keeps the reason, so every later
// call still says why it was skipped, and it expires, because the MCP server is
// one process for a whole working day.
const REFUSAL_TTL_MS = 5 * 60_000;
const refused = new Map<KeylessEngine, { why: string; until: number }>();

/** Forget the memoized reachability verdicts (tests drive several scenarios). */
export function resetDiscoveryProbes(): void {
  searxngDown = false;
  firecrawlDown = false;
  refused.clear();
  resetRepositorySearch();
  resetFirecrawlProbe();
}

export interface Discovery {
  urls: string[];
  via: string;
  notes: string[];
  /** Engines that never answered. Empty with no urls = the web really had nothing. */
  unavailable: string[];
}

// Resolve candidate URLs for a query under the chosen engine policy. `auto`
// tries SearXNG, then the engine's public keyless ladder (DuckDuckGo, DuckDuckGo
// Lite, Mojeek). The `host` engine (and the all-failed case)
// returns no URLs and signals the agent to use its built-in web search and feed
// URLs back via `construct research --url` (the drill commands only print —
// `research --url` is what pins the pages into the dossier).
//
// `repos` is for the angles a repository can answer: when every engine of `auto`
// refused, that subject is asked of GitHub's own keyless search. The engines stay
// in `unavailable`, because the web still was not searched.
export async function discover(query: string, engine: WebEngine, n: number, repos?: string): Promise<Discovery> {
  const notes: string[] = [];
  const unavailable: string[] = [];
  const down = (why: string): void => {
    notes.push(why);
    unavailable.push(why);
  };
  if (engine !== "host" && isOffline()) {
    down(`Web discovery ${OFFLINE_NOTE}. Pin cached pages with \`construct research --offline --url <url,...>\`.`);
    return { urls: [], via: "none", notes, unavailable };
  }
  // EXPLICIT ONLY — deliberately absent from the `auto` cascade. Firecrawl's
  // /search is keyless (it delegates to SearXNG internally), but it rides on the
  // heavy `extract` profile; probing it in `auto` would make the default path pay
  // for a container almost nobody has running.
  if (engine === "firecrawl") {
    // The engine's client answers `{ hits }` or `{ why }` rather than a bare
    // list-or-null, so "reachable but empty" and "not reachable" stop being the
    // same value — and the reason it gives is better than the one guessed here.
    const attempt = firecrawlDown ? undefined : await searchViaFirecrawl(query, n);
    const f = attempt?.hits ? attempt.hits.map((h) => h.url).slice(0, n) : null;
    if (f === null) firecrawlDown = true;
    if (f?.length) return { urls: f, via: "firecrawl", notes, unavailable };
    const base = firecrawlBase();
    if (f !== null) notes.push("Firecrawl search returned no results.");
    else
      down(
        base
          ? `Firecrawl unreachable at ${base}. Run \`construct firecrawl up\`.`
          : "Firecrawl is disabled (--firecrawl off / CONSTRUCT_FIRECRAWL=off); nothing to query.",
      );
  }
  if (engine === "searxng" || engine === "auto") {
    // null = unreachable/parse failure; [] = reachable but zero results. Once
    // it is unreachable, stay off it — but keep reporting it when the user
    // pinned that engine explicitly, or the failure would go unexplained.
    const s = searxngDown ? null : await viaSearxng(query, n);
    if (s === null) searxngDown = true;
    if (s?.length) return { urls: s, via: "searxng", notes, unavailable };
    if (engine === "searxng") {
      if (s === null) down(`SearXNG unreachable at ${SEARXNG_BASE}. Run \`construct semantic up\`.`);
      else if (searxngThrottled.length)
        down(
          `SearXNG returned no results — its upstream engines are throttling this instance, which is transient: ${searxngThrottled.join(", ")}. Retry in a few minutes.`,
        );
      else notes.push("SearXNG returned no results.");
    }
  }
  if (engine === "ddg" || engine === "auto") {
    // The engine's client tells a refusal (DuckDuckGo serves its anti-bot page
    // with a success status) from an empty result page. Scraping here and
    // counting anchors could not, and reported a block as "no results".
    const ladder = keylessEngines().filter((e) => engine === "auto" || e.startsWith("ddg"));
    if (!ladder.length) down("Public web engines are disabled (CONSTRUCT_ENGINES).");
    for (const e of ladder) {
      const before = refused.get(e);
      if (before && before.until > Date.now()) {
        down(before.why);
        continue;
      }
      const r = await searchViaKeyless(e, query, { limit: n, timeoutMs: DDG_TIMEOUT_MS });
      // Whatever an earlier rung could not answer, this one did.
      if (r.hits.length) return { urls: r.hits.map((h) => h.url), via: ENGINE_LABEL[e], notes, unavailable: [] };
      const why = r.note ?? `${ENGINE_LABEL[e]} returned no results.`;
      if (r.answered) {
        notes.push(why);
        // A page that was served and is empty is an answer: do not go fishing.
        unavailable.length = 0;
        break;
      }
      down(why);
      refused.set(e, { why, until: Date.now() + REFUSAL_TTL_MS });
    }
  }
  let found: string[] = [];
  // Only in place of engines that refused: whoever switched them off
  // (CONSTRUCT_ENGINES) did not ask for the subject to go to another site.
  if (engine === "auto" && repos && unavailable.length && keylessEngines().length) {
    const g = await searchRepositories(repos, n);
    found = g.urls;
    notes.push(
      found.length
        ? "The web engines refused, so GitHub's repository search was used instead: these are open-source projects only, not the market."
        : (g.error ?? "GitHub's repository search, used instead of the web engines that refused, returned no results."),
    );
  }
  if (engine === "host" || engine === "auto") {
    notes.push(
      (unavailable.length ? "The web was NOT searched: no keyless engine answered. " : "No keyless engine returned results. ") +
        "Use the agent's built-in web search to find URLs, " +
        "then ground them with `construct research --out <run> --url <url,...>` " +
        "(the `web` drill only prints — `research --url` is what persists them to the dossier).",
    );
  }
  return { urls: found, via: found.length ? "github" : "none", notes, unavailable };
}

// Fetch a set of URLs and turn each into grounded evidence of the given source
// kind. Shared by the market angle and the `construct web --url` drill-down.
export async function webFetchUrls(
  urls: string[],
  question: string | string[],
  perSource: number,
  source: SourceKind = "market",
  fetchAll = false,
  concurrency: number = FETCH_CONCURRENCY,
): Promise<{ items: RawItem[]; notes: string[]; unavailable: string[] }> {
  const items: RawItem[] = [];
  const notes: string[] = [];
  const unread: string[] = [];
  // Discovery shares the per-source budget across pages; but URLs the user named
  // explicitly (fetchAll) must all be fetched, never silently dropped.
  const toFetch = fetchAll ? urls : urls.slice(0, Math.max(1, Math.ceil(perSource / 2)));

  // Fetch concurrently, fold in order. Pages are independent; fetching them one
  // at a time made page latency additive and dominated the whole run.
  const fetched = await pool(toFetch, concurrency, async (url) => {
    try {
      // The cache is not optional here and neither is consent-stripping: this
      // skill's loop re-runs the same research constantly, and a banner line is
      // exactly what gets picked as the excerpt on a low-keyword page. Both are
      // passed explicitly rather than hidden in a wrapper, so the one call site
      // that fetches pages says what it is asking for.
      return { url, metaDescription: undefined, ...(await cachedFetchAndExtract(url, { stripConsent: true }, true)) };
    } catch (e) {
      // One unreachable page must never abort the angle.
      return { url, text: "", note: `Could not fetch ${url}: ${(e as Error).message}`, metaDescription: undefined };
    }
  });

  for (const { url, text, note, metaDescription } of fetched) {
    if (note) notes.push(note);
    if (!text) {
      unread.push(note ?? `${url} returned no readable text.`);
      if (!note) notes.push(unread.at(-1)!);
      continue;
    }
    const ex = excerptsFromText(text, url, `${labelFor(source)} — ${url}`, source, question, perSource);
    if (ex.length) {
      // A low-signal excerpt (no line matched the question — the top-of-page
      // fallback, often a banner) is replaced by the page's own meta
      // description when one exists; a cleaner low-signal snippet to adjudicate.
      for (const item of ex) {
        if (item.meta?.lowSignal && metaDescription) item.snippet = metaDescription;
      }
      items.push(...ex);
    } else {
      items.push({
        source,
        title: `${labelFor(source)} — ${url}`,
        ref: url,
        location: url,
        score: 0,
        snippet: metaDescription ?? text.slice(0, 800),
        url,
        meta: { lowSignal: true },
      });
    }
  }
  // A page named by the user that could not be read is missing evidence. Pages
  // discovery came up with are candidates: losing one is routine, losing all of
  // them means the source was not read.
  return { items, notes, unavailable: fetchAll || unread.length === fetched.length ? unread : [] };
}

function labelFor(source: SourceKind): string {
  return source === "docs" ? "Docs" : source === "oss" ? "OSS" : "Web";
}
