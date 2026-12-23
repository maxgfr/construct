import { existsSync } from "node:fs";
import { join } from "node:path";
import { cacheRoot, resolveRepo, ensureClone } from "../clone.js";
import { walk, readText } from "../walk.js";
import { providerFor } from "../providers/registry.js";
import { discover } from "./web.js";
import { excerptsFromText } from "./fetch.js";
import { isOffline, OFFLINE_NOTE } from "./cache.js";
import { pool } from "./pool.js";
import { SEED_CONCURRENCY } from "../config.js";
import type { ResearchContext, SourceResult, RawItem } from "../types.js";

// Top-level GitHub/GitLab namespaces that are site sections, not repo owners.
// Web discovery routinely surfaces them (github.com/topics/x, /collections/y);
// treating one as a repo means a doomed clone plus rejected issue/PR queries.
const NON_REPO_OWNERS = new Set([
  "topics",
  "search",
  "collections",
  "trending",
  "explore",
  "marketplace",
  "sponsors",
  "features",
  "about",
  "pricing",
  "login",
  "join",
  "signup",
  "settings",
  "notifications",
  "issues",
  "pulls",
  "orgs",
  "apps",
  "blog",
  "site",
  "enterprise",
  "customer-stories",
  "security",
  "readme",
  "events",
  "dashboard",
  "groups",
  "users",
  "help",
  "projects",
  "-",
]);

// Canonicalise a repo URL down to host/owner/repo (drop deep paths, .git, etc.).
// Returns undefined for URLs whose "owner" is a reserved site section.
export function canonicalRepoUrl(url: string): string | undefined {
  const m = /^(https?:\/\/(?:github|gitlab)\.com\/([A-Za-z0-9._-]+)\/[A-Za-z0-9._-]+)/i.exec(url);
  if (!m || NON_REPO_OWNERS.has(m[2]!.toLowerCase())) return undefined;
  return m[1]!.replace(/\.git$/, "");
}

// Normalise a user-provided OSS seed to something resolveRepo can clone/mine, or
// drop it. A github.com URL is canonicalised to host/owner/repo (the same as
// discovered URLs) — github owner/repo is always exactly two path segments, so a
// deep URL (…/tree/main) that resolveRepo would otherwise mis-split into
// owner="a/b/tree", repo="main" is trimmed, and a reserved site section (topics/…)
// is dropped. Every other form resolveRepo understands — other-host URLs, scp
// (git@…), host/owner/repo, gitlab subgroups (kept whole — canonicalising would
// wrongly collapse them), bare owner/repo, a local checkout — is kept iff it
// resolves to a cloneable ref. Free text is dropped. Fixes seeds the old
// two-regex filter silently lost (non-github/gitlab URLs, scp form) and deep
// github URLs it mis-resolved.
export function normalizeSeed(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  if (/^https?:\/\/github\.com\//i.test(s)) return canonicalRepoUrl(s);
  const ref = resolveRepo(s);
  return ref.isLocal || (ref.owner && ref.repo) ? s : undefined;
}

export function languageHistogram(files: { ext: string }[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const f of files) {
    const ext = f.ext.replace(/^\./, "");
    if (!ext) continue;
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// The `oss` angle: mine comparable open-source projects for prior art and real
// pitfalls. Discover candidate repos (from brief.ossSeeds or the web), clone
// each, fingerprint it (language mix + README excerpt), and pull related
// issues/PRs via the host provider. Emits `oss` + `issue` + `pr` evidence.
export async function ossAngle(ctx: ResearchContext): Promise<SourceResult[]> {
  const notes: string[] = [];
  const unavailable: string[] = [];
  // Accept everything resolveRepo understands: full URLs (any host), scp form,
  // host/owner/repo, gitlab subgroups (a/b/c), bare owner/repo shorthand and
  // local checkouts — canonicalising github/gitlab URLs and dropping free text.
  let seeds = [...new Set(ctx.brief.ossSeeds.map(normalizeSeed).filter((x): x is string => !!x))];

  if (seeds.length === 0) {
    const subject = ctx.query || ctx.brief.idea;
    const q = `${subject} open source github`;
    const d = await discover(q, ctx.webEngine, ctx.perSource, subject);
    notes.push(`OSS discovery via ${d.via} for "${q}".`, ...d.notes);
    unavailable.push(...d.unavailable);
    seeds = [...new Set(d.urls.map(canonicalRepoUrl).filter((x): x is string => !!x))];
  }
  seeds = seeds.slice(0, 3);
  if (seeds.length === 0) {
    // An engine that refused to answer is not a web with no prior art in it.
    const none = unavailable.length
      ? "OSS prior art was NOT searched — discovery was unavailable. Name repositories with --seeds (or brief.ossSeeds), or retry later."
      : "No comparable OSS projects found.";
    return [{ source: "oss", items: [], notes: [...notes, none], unavailable }];
  }

  const ossItems: RawItem[] = [];
  const issueItems: RawItem[] = [];
  const prItems: RawItem[] = [];
  const q = ctx.query || ctx.brief.idea;

  // One independent chain per seed (clone → fingerprint → issues → PRs). They
  // used to run strictly one after another, so three seeds meant three serial
  // clones plus up to a dozen serial search round-trips each. Overlap a couple
  // at a time — clones are heavy on disk and network, so this is deliberately
  // narrower than the page-fetch pool — and fold in seed order.
  const perSeed = await pool(seeds, SEED_CONCURRENCY, async (seed) => {
    const local = { oss: [] as RawItem[], issues: [] as RawItem[], prs: [] as RawItem[], notes: [] as string[], down: [] as string[] };
    const ref = resolveRepo(seed);
    let dir: string | undefined;
    try {
      // `--offline` may read a checkout that is already here, never make one.
      if (isOffline() && !ref.isLocal && !existsSync(join(cacheRoot(), ref.slug, ".git"))) throw new Error(OFFLINE_NOTE);
      // A refresh is a `git fetch`, so `--offline` wins over `--refresh`.
      dir = await ensureClone(ref, { refresh: ctx.refresh && !isOffline() });
    } catch (e) {
      const why = `Could not clone ${ref.raw}: ${(e as Error).message}`;
      local.notes.push(why);
      local.down.push(why);
    }
    const repoLabel = ref.owner && ref.repo ? `${ref.owner}/${ref.repo}` : ref.slug;

    if (dir) {
      const files = walk(dir);
      const langs = languageHistogram(files)
        .slice(0, 6)
        .map(([e, c]) => `${e}:${c}`)
        .join(", ");
      let snippet = `Languages: ${langs || "n/a"} · files: ${files.length}.`;
      const readme = files.find((f) => /^readme(\.|$)/i.test(f.rel)) ?? files.find((f) => /(^|\/)readme\./i.test(f.rel));
      if (readme) {
        const text = readText(readme.abs);
        const ex = excerptsFromText(text, ref.webUrl ?? ref.raw, repoLabel, "oss", q, 1);
        if (ex[0]) snippet += `\n\n${ex[0].snippet}`;
      }
      local.oss.push({
        source: "oss",
        title: `${repoLabel} — prior art`,
        ref: repoLabel,
        location: ref.webUrl,
        score: files.length,
        snippet,
        url: ref.webUrl,
      });
    }

    // Pitfalls: related issues/PRs (works even if the clone failed, as long as
    // owner/repo resolved). Issues and PRs are independent queries — run them
    // together rather than back to back.
    if (ref.owner && ref.repo) {
      const provider = providerFor(ref.host);
      const [iss, prs] = await Promise.all([provider.search(ref, q, "issue", ctx.perSource), provider.search(ref, q, "pr", ctx.perSource)]);
      local.issues.push(...iss.items);
      local.prs.push(...prs.items);
      local.notes.push(...iss.notes, ...prs.notes);
      local.down.push(...(iss.unavailable ?? []), ...(prs.unavailable ?? []));
    }
    return local;
  });

  for (const r of perSeed) {
    ossItems.push(...r.oss);
    issueItems.push(...r.issues);
    prItems.push(...r.prs);
    notes.push(...r.notes);
    unavailable.push(...r.down);
  }

  return [
    { source: "oss", items: ossItems, notes, unavailable },
    { source: "issue", items: issueItems, notes: [] },
    { source: "pr", items: prItems, notes: [] },
  ];
}
