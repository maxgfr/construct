import type { RepoRef } from "../types.js";
import { shAsync, have, rankedKeywords } from "../util.js";
import { getUnlessOffline } from "../research/fetch.js";
import { isOffline, OFFLINE_NOTE } from "../research/cache.js";
import { DDG_TIMEOUT_MS } from "../config.js";
import type { Provider, RawItem, IssueKind } from "./registry.js";

// Map the GitHub search/issues payload into RawItems. Exported for testing the
// parsing edge cases (labels as strings vs objects, the draft flag, missing
// fields). Null/non-object array elements are filtered first so one bad element
// can't throw and kill the whole angle (mirrors loadEvidence's guard).
export function toItems(raw: any[], kind: IssueKind): RawItem[] {
  return (raw ?? [])
    .filter((it) => it && typeof it === "object")
    .map((it) => {
      const body = String(it.body ?? "")
        .replace(/\r/g, "")
        .trim()
        .slice(0, 1200);
      const labels = (it.labels ?? [])
        .map((l: any) => (typeof l === "string" ? l : l.name))
        .filter(Boolean)
        .join(", ");
      const state = it.draft ? "draft" : it.state;
      return {
        source: kind,
        title: `#${it.number} ${it.title} [${state}]`,
        ref: `${kind}#${it.number}`,
        location: it.html_url,
        score: Number(it.score ?? 0),
        snippet:
          `state: ${state}` +
          (labels ? ` · labels: ${labels}` : "") +
          ` · comments: ${it.comments ?? 0} · updated: ${it.updated_at ?? "?"}\n\n` +
          (body || "(no description)"),
        url: it.html_url,
        meta: { number: it.number, state, isPR: !!it.pull_request },
      };
    });
}

// Resolving a renamed repository, and naming the right API host, both come from
// the vendored engine as of webindex v1.14.0.
//
// They were forked over their SIGNATURES, not their behaviour: the engine's
// `apiBase` took a RepoRef where this layer only has a host string, and its
// `canonicalRepo` returned an `owner/repo` slug where this layer builds URLs
// from the parts. The engine now accepts a bare host and exposes
// `canonicalRepoRef`, which returns the parts and memoises them — and which
// picked up this copy's one real capability on the way, preferring the
// authenticated `gh` CLI over the small anonymous REST quota.
import { apiBase, canonicalRepoRef as canonicalRepo } from "../engine.js";

// The `gh` CLI only targets the host it's authenticated to (github.com here), so
// only use it for github.com and fall back to host-correct REST elsewhere. Kept
// local: the search path below reaches for `gh` too, and this is the question it
// asks, not one the engine exports.
function ghUsable(host: string): boolean {
  return have("gh") && /(^|\.)github\.com$/i.test(host);
}

// Run a single GitHub search/issues query for the given terms. Prefers the `gh`
// CLI (keyless, authenticated, higher rate limit); falls back to public REST.
async function query(ref: RepoRef, terms: string[], kind: IssueKind, perSource: number): Promise<{ items: RawItem[]; error?: string }> {
  const q = `repo:${ref.owner}/${ref.repo} type:${kind} ${terms.join(" ")}`.trim();

  if (ghUsable(ref.host)) {
    const res = await shAsync("gh", [
      "api",
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=${q}`,
      "-f",
      `per_page=${perSource}`,
      "-f",
      "sort=updated",
      "-f",
      "order=desc",
    ]);
    if (res.ok) {
      try {
        return { items: toItems(JSON.parse(res.stdout).items, kind) };
      } catch {
        /* fall through to REST */
      }
    }
  }

  const url = `${apiBase(ref.host)}/search/issues?q=${encodeURIComponent(q)}` + `&per_page=${perSource}&sort=updated&order=desc`;
  const r = await getUnlessOffline(url, { accept: "application/vnd.github+json" });
  if (!r.ok) {
    const hint =
      r.status === 422
        ? `query rejected (422) for repo:${ref.owner}/${ref.repo} — the repo may be moved/renamed/private, or the query had no valid terms`
        : `status ${r.status}; run \`gh auth login\` for higher-rate access`;
    return { items: [], error: `GitHub ${kind} search unavailable (${hint}).` };
  }
  try {
    return { items: toItems(JSON.parse(r.body).items, kind) };
  } catch {
    return { items: [], error: `GitHub ${kind} search returned an unparseable response.` };
  }
}

// Anonymous repository search allows ten requests a minute. Once GitHub says the
// allowance is used up, wait as long as it asks instead of insisting.
const SEARCH_WINDOW_MS = 60_000;
let limitedUntil = 0;
const limited = (): string =>
  `GitHub repository search: the limit for anonymous requests is reached, retry in ${Math.ceil((limitedUntil - Date.now()) / 1000)} s.`;

export function resetRepositorySearch(): void {
  limitedUntil = 0;
}

/**
 * Public repositories about a subject, by GitHub's keyless search.
 *
 * GitHub ANDs the words of a query, so the most specific three are tried first,
 * then two, then one: three requests at most.
 */
export async function searchRepositories(subject: string, n: number): Promise<{ urls: string[]; error?: string }> {
  const ranked = rankedKeywords(subject);
  for (const terms of uniqueAttempts([ranked.slice(0, 3), ranked.slice(0, 2), ranked.slice(0, 1)])) {
    if (limitedUntil > Date.now()) return { urls: [], error: limited() };
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(terms.join(" "))}&per_page=${n}`;
    const r = await getUnlessOffline(url, { accept: "application/vnd.github+json", timeoutMs: DDG_TIMEOUT_MS, retries: 0 });
    if (r.rateLimited) {
      limitedUntil = Date.now() + (r.retryAfterMs ?? SEARCH_WINDOW_MS);
      return { urls: [], error: limited() };
    }
    if (!r.ok) return { urls: [], error: `GitHub repository search unavailable (status ${r.status}).` };
    try {
      const found = (JSON.parse(r.body).items ?? []).map((it: any) => it?.html_url).filter((u: unknown) => typeof u === "string");
      if (found.length) return { urls: found.slice(0, n) };
    } catch {
      return { urls: [], error: "GitHub repository search returned an unparseable response." };
    }
  }
  return { urls: [] };
}

// GitHub provider. Covers github.com and GitHub Enterprise hosts. GitHub
// free-text issue/PR search ANDs its terms, so a many-keyword query
// over-constrains to zero. Strategy: try a precise AND of the most-specific
// keywords first; if that's empty, pool single-term results and re-rank by
// keyword coverage so on-topic items beat recency-sorted noise.
export const github: Provider = {
  name: "github",
  matches: (host) => /(^|\.)github\.com$/i.test(host) || /github/i.test(host),

  async search(ref0, question, kind, perSource) {
    if (!ref0.owner || !ref0.repo) {
      return { items: [], notes: ["No owner/repo resolved; cannot query GitHub issues/PRs."] };
    }
    // `gh` and the rename lookup do not go through httpGet, so refuse here.
    if (isOffline()) {
      const why = `GitHub ${kind} search ${OFFLINE_NOTE}.`;
      return { items: [], notes: [why], unavailable: [why] };
    }
    // Search under the repo's canonical name so a rename doesn't 422 every query.
    const canon = await canonicalRepo(ref0);
    const ref: RepoRef = { ...ref0, owner: canon.owner, repo: canon.repo };
    const ranked = rankedKeywords(question);
    if (ranked.length === 0) return { items: [], notes: [`No keywords to search ${kind}s.`] };
    let lastError: string | undefined;

    // 1) Precise: AND of the 3 then 2 most-specific keywords. Finds tightly
    //    on-topic items when they exist; rank by coverage and return.
    for (const terms of uniqueAttempts([ranked.slice(0, 3), ranked.slice(0, 2)])) {
      const { items, error } = await query(ref, terms, kind, perSource * 2);
      if (error) lastError = error;
      if (items.length) return { items: rerank(items, ranked).slice(0, perSource), ...degraded(lastError) };
    }

    // 2) Broad: union of single-term queries over the top keywords, then re-rank
    //    by how many of the question's keywords each result actually mentions.
    //    Stops a single common term (e.g. "progress" from "in-progress") from
    //    short-circuiting to off-topic, recency-sorted results — the on-topic
    //    term ("cookieless") gets pooled in and rises to the top by coverage.
    const seen = new Map<string, RawItem>();
    for (const t of ranked.slice(0, 4)) {
      const { items, error } = await query(ref, [t], kind, perSource * 2);
      if (error) lastError = error;
      for (const it of items) if (!seen.has(it.ref)) seen.set(it.ref, it);
    }
    const merged = rerank([...seen.values()], ranked).slice(0, perSource);
    if (merged.length || lastError) return { items: merged, ...degraded(lastError) };
    return { items: [], notes: [`No ${kind}s matched the question.`] };
  },
};

// A failed query is reported even when the other ones returned something: the
// list is then partial, and a partial list must not read as the whole one.
const degraded = (error?: string): { notes: string[]; unavailable?: string[] } => (error ? { notes: [error], unavailable: [error] } : { notes: [] });

// Re-rank issues/PRs by how many of the question's keywords each item actually
// mentions (title + body), breaking ties by GitHub's own relevance score.
export function rerank(items: RawItem[], ranked: string[]): RawItem[] {
  const terms = ranked.map((t) => t.toLowerCase());
  const coverage = (it: RawItem): number => {
    const hay = `${it.title} ${it.snippet}`.toLowerCase();
    let c = 0;
    for (const t of terms) if (hay.includes(t)) c++;
    return c;
  };
  return items
    .map((it) => ({ it, c: coverage(it), s: it.score }))
    .sort((a, b) => b.c - a.c || b.s - a.s)
    .map((x) => x.it);
}

// Dedupe attempt term-lists (so [a,b,c],[a,b],[a] don't repeat when there are
// fewer keywords) while preserving order.
function uniqueAttempts(lists: string[][]): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const l of lists) {
    const key = l.join("\0");
    if (l.length && !seen.has(key)) {
      seen.add(key);
      out.push(l);
    }
  }
  return out;
}
