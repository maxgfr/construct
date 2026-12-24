import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, resetDiscoveryProbes, webFetchUrls } from "../src/research/web.js";
import { marketAngle } from "../src/research/market.js";
import { runResearch } from "../src/research/registry.js";
import { ossAngle } from "../src/research/oss.js";
import { semanticRescore } from "../src/research/semantic.js";
import { analyzeRun } from "../src/analyze.js";
import { renderSRD } from "../src/render.js";
import { maskUrlSecrets } from "../src/util.js";
import { stackoverflow } from "../src/research/stackoverflow.js";
import { providerFor } from "../src/providers/registry.js";
import { resolveRepo } from "../src/clone.js";
import { configureCache } from "../src/research/cache.js";
import { WEB_ENGINE_INPUTS, normalizeWebEngine } from "../src/types.js";

// Build a minimal Response-like object for the global fetch mock.
function res(body: string, opts: { ok?: boolean; status?: number; contentType?: string } = {}) {
  return {
    ok: opts.ok ?? true,
    status: opts.status ?? 200,
    headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? (opts.contentType ?? "text/html") : null) },
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    text: async () => body,
  };
}

const ddgHtml = (urls: string[]) => urls.map((u) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}&rut=x">title</a>`).join("\n");

afterEach(() => vi.unstubAllGlobals());

describe("discover (three-tier keyless web search)", () => {
  it("returns SearXNG results first under the auto policy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("8888"))
          return res(JSON.stringify({ results: [{ url: "https://s1.com" }, { url: "https://s2.com" }] }), { contentType: "application/json" });
        return res("", { ok: false, status: 404 });
      }),
    );
    const d = await discover("read later app", "auto", 5);
    expect(d.via).toBe("searxng");
    expect(d.urls).toEqual(["https://s1.com", "https://s2.com"]);
  });

  it("falls back to DuckDuckGo and decodes the uddg redirector", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("8888")) return res("", { ok: false, status: 0 }); // SearXNG down
        if (String(url).includes("duckduckgo")) return res(ddgHtml(["https://real-one.com/page", "https://real-two.com"]));
        return res("", { ok: false, status: 404 });
      }),
    );
    const d = await discover("read later app", "auto", 5);
    expect(d.via).toBe("duckduckgo");
    expect(d.urls).toContain("https://real-one.com/page");
    expect(d.urls.some((u) => u.includes("duckduckgo.com"))).toBe(false);
  });

  it("emits a host web-search hint when no keyless engine returns results", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res("", { ok: false, status: 404 })),
    );
    const d = await discover("x", "auto", 5);
    expect(d.urls).toEqual([]);
    expect(d.notes.join(" ")).toMatch(/built-in web search/i);
  });
});

describe("the `host` web engine (formerly `claude`)", () => {
  it("skips keyless discovery and only emits the host web-search hint", async () => {
    const fetchMock = vi.fn(async () => res("", { ok: false, status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    const d = await discover("x", "host", 5);
    expect(d).toMatchObject({ urls: [], via: "none" });
    expect(d.notes.join(" ")).toMatch(/built-in web search/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still accepts `claude` as a deprecated alias of `host`", () => {
    expect(WEB_ENGINE_INPUTS).toContain("host");
    expect(WEB_ENGINE_INPUTS).toContain("claude");
    expect(normalizeWebEngine("claude")).toBe("host");
    expect(normalizeWebEngine("host")).toBe("host");
    expect(normalizeWebEngine("auto")).toBe("auto");
  });
});

describe("URL-grounding guidance points at the command that actually persists", () => {
  // construct-ERR-1: web|oss|tech|so are PRINT-ONLY (printDrill writes stdout,
  // persists nothing); only `construct research --url` pins pages into the
  // dossier. The host web-search fallback note must therefore name `research --url`,
  // NOT the print-only `web --url` drill (which leaves the claim ungrounded).
  it("the host web-search fallback note names `research --url` (persists), not the print-only `web --url` drill", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res("", { ok: false, status: 404 })),
    );
    const d = await discover("x", "auto", 5);
    const note = d.notes.join(" ");
    expect(note).toMatch(/built-in web search/i);
    // Names the command that ACTUALLY grounds (writes the dossier)…
    expect(note).toMatch(/construct research[^`]*--url/);
    // …and does NOT tell the user to "ground" with the print-only web drill.
    expect(note).not.toMatch(/ground[^`]*construct web --url/);
  });

  it("the command the note names (research --url) grows evidence.json", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("pinned.example.com")) return res("<p>A creator marketplace with campaign briefs and escrow payments.</p>");
        return res("", { ok: false, status: 404 }); // discovery engines down
      }),
    );
    const runDir = mkdtempSync(join(tmpdir(), "construct-url-ground-"));
    try {
      const ctx = {
        brief: { idea: "a creator marketplace", competitors: [], featureWishlist: [] },
        runDir,
        angles: ["market"],
        query: "",
        webEngine: "auto",
        semantic: false,
        perSource: 6,
        refresh: false,
        marketUrls: ["https://pinned.example.com/features"],
      } as never;
      await runResearch(ctx, new Date().toISOString());
      const ev = JSON.parse(readFileSync(join(runDir, "evidence", "evidence.json"), "utf8"));
      expect(ev.length).toBeGreaterThan(0); // research --url persisted the pinned page
      expect(JSON.stringify(ev)).toContain("pinned.example.com");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});

describe("webFetchUrls", () => {
  it("fetches a page and grounds excerpts around the question keywords", async () => {
    const page = "<html><body><p>Intro</p><p>The search index supports full-text search with tagging.</p></body></html>";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(page)),
    );
    const { items } = await webFetchUrls(["https://example.com"], "full-text search", 6, "market");
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]!.source).toBe("market");
    expect(items[0]!.snippet).toMatch(/full-text search/i);
  });

  it("fetches ALL user-named URLs when fetchAll is set (does not drop half)", async () => {
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetched.push(String(url));
        return res(`<p>content about search at ${url}</p>`);
      }),
    );
    const urls = ["https://a.com", "https://b.com", "https://c.com", "https://d.com"];
    const { items } = await webFetchUrls(urls, "search", 2, "docs", true);
    expect(fetched.length).toBe(4); // all four, despite perSource=2
    expect(items.every((i) => i.source === "docs")).toBe(true);
  });

  it("marks a pinned page low-signal and prefers its meta description when nothing matches", async () => {
    const page = `<html><head><meta name="description" content="Official pricing and rate limits for the API."></head><body><div id="cookie">We use cookies. Accept all cookies to continue.</div><p>Totally unrelated marketing filler about our mission.</p></body></html>`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(page)),
    );
    const { items } = await webFetchUrls(["https://docs.example/pricing"], "quantum entanglement teleportation", 6, "docs", true);
    expect(items.length).toBe(1);
    expect(items[0]!.meta?.lowSignal).toBe(true);
    expect(items[0]!.snippet).toMatch(/Official pricing and rate limits/); // meta description, not the cookie banner
    expect(items[0]!.snippet).not.toMatch(/Accept all cookies/);
  });
});

describe("marketAngle — pinned URLs (research --url)", () => {
  it("fetches pinned URLs into the market evidence even when discovery finds nothing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("pinned.example.com")) return res("<p>A creator marketplace with campaign briefs and escrow payments.</p>");
        return res("", { ok: false, status: 404 }); // discovery engines down
      }),
    );
    const ctx = {
      brief: { idea: "a creator marketplace", competitors: [], featureWishlist: [] },
      runDir: "/tmp/none",
      angles: ["market"],
      query: "",
      webEngine: "auto",
      semantic: false,
      perSource: 6,
      refresh: false,
      marketUrls: ["https://pinned.example.com/features"],
    } as never;
    const [r] = await marketAngle(ctx);
    expect(r!.items.length).toBeGreaterThan(0);
    expect(r!.items[0]!.ref).toContain("pinned.example.com");
    expect(r!.notes.join(" ")).toMatch(/pinned/i);
  });

  it("keeps every pinned page and fills the remaining budget with discovered ones", async () => {
    const ddg = (urls: string[]) => urls.map((u) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}&rut=x">t</a>`).join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("8888")) return res("", { ok: false, status: 0 });
        if (u.includes("duckduckgo")) return res(ddg(["https://found-1.com", "https://found-2.com", "https://found-3.com"]));
        return res(`<p>marketplace content at ${u}</p>`);
      }),
    );
    const ctx = {
      brief: { idea: "a creator marketplace", competitors: [], featureWishlist: [] },
      runDir: "/tmp/none",
      angles: ["market"],
      query: "marketplace",
      webEngine: "auto",
      semantic: false,
      perSource: 3,
      refresh: false,
      marketUrls: ["https://pin-1.com", "https://pin-2.com"],
    } as never;
    const [r] = await marketAngle(ctx);
    const refs = r!.items.map((i) => i.ref).join(" ");
    expect(refs).toContain("pin-1.com");
    expect(refs).toContain("pin-2.com");
    expect(r!.items.length).toBeLessThanOrEqual(3); // stays within the per-source budget
  });
});

describe("feature-targeted excerpting (multi-question)", () => {
  const page = [
    "<html><body>",
    "<p>Acme is a creator marketplace for brands.</p>",
    "<p>Filler line.</p>",
    "<p>Filler two.</p>",
    "<p>Filler three.</p>",
    "<p>Filler four.</p>",
    "<p>Filler five.</p>",
    "<p>Filler six.</p>",
    "<p>Filler seven.</p>",
    "<p>Filler eight.</p>",
    "<p>Filler nine.</p>",
    "<p>Filler ten.</p>",
    "<p>Filler eleven.</p>",
    "<p>Filler twelve.</p>",
    "<p>Filler thirteen.</p>",
    "<p>Filler fourteen.</p>",
    "<p>Escrow payment is released to the creator once the brand approves the delivered content submission.</p>",
    "</body></html>",
  ].join("\n");

  it("webFetchUrls accepts multiple questions and windows excerpts around the best-covered one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(page)),
    );
    const { items } = await webFetchUrls(
      ["https://acme.example.com/how-it-works"],
      ["creator marketplace brands", "Pay creators through escrow released on approval of the delivered content submission"],
      6,
      "market",
      true,
    );
    expect(items.map((i) => i.snippet).join(" ")).toMatch(/escrow payment is released/i);
  });

  it("marketAngle excerpts pinned pages against the brief's feature texts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("acme.example.com")) return res(page);
        return res("", { ok: false, status: 404 });
      }),
    );
    const ctx = {
      brief: {
        idea: "a creator marketplace",
        competitors: [],
        featureWishlist: [{ title: "Pay creators through escrow", notes: "released on approval of the delivered content submission" }],
      },
      runDir: "/tmp/none",
      angles: ["market"],
      query: "",
      webEngine: "auto",
      semantic: false,
      perSource: 6,
      refresh: false,
      marketUrls: ["https://acme.example.com/how-it-works"],
    } as never;
    const [r] = await marketAngle(ctx);
    expect(r!.items.map((i) => i.snippet).join(" ")).toMatch(/escrow payment is released/i);
  });
});

// SearXNG answers 200 with an EMPTY result list when its own upstreams have
// throttled it, naming them in `unresponsive_engines`. Reporting that as a query
// with no hits sends you rewording a question that was fine.
describe("SearXNG throttling", () => {
  // `searxngDown` is memoised for the process: an earlier case in this file
  // marks it dead, which would make these read as "unreachable".
  beforeEach(() => resetDiscoveryProbes());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetDiscoveryProbes();
  });

  it("names the throttled upstream engines and says it is transient", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        res(
          JSON.stringify({
            results: [],
            unresponsive_engines: [
              ["brave", "Suspended: too many requests"],
              ["duckduckgo", "CAPTCHA"],
            ],
          }),
          { contentType: "application/json" },
        ),
      ),
    );
    const r = await discover("anything", "searxng", 5);
    expect(r.urls).toHaveLength(0);
    const note = r.notes.join(" ");
    expect(note).toMatch(/throttling this instance/i);
    expect(note).toMatch(/transient/i);
    expect(note).toContain("brave (Suspended: too many requests)");
  });

  it("still says plainly when a query simply has no hits", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(JSON.stringify({ results: [] }), { contentType: "application/json" })),
    );
    const r = await discover("anything", "searxng", 5);
    expect(r.notes.join(" ")).toContain("SearXNG returned no results.");
    expect(r.notes.join(" ")).not.toMatch(/throttling/i);
  });
});

// DuckDuckGo serves its anti-bot page with HTTP 202: `ok`, no result anchors.
const CHALLENGE = `<html><body><div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div></body></html>`;

describe("an outage is not an empty web", () => {
  beforeEach(() => resetDiscoveryProbes());
  afterEach(() => {
    vi.unstubAllGlobals();
    resetDiscoveryProbes();
    configureCache({ refresh: false, offline: false });
  });
  const ctx = () =>
    ({
      brief: { idea: "uptime monitor", ossSeeds: [], competitors: [], candidateTech: [], featureWishlist: [] },
      query: "",
      webEngine: "auto",
      perSource: 6,
      concurrency: 1,
    }) as any;

  it("says every engine refused, names them, and asks each only once per run", async () => {
    const fetchMock = vi.fn(async (url: string) => (String(url).includes("8888") ? res("", { ok: false, status: 0 }) : res(CHALLENGE, { status: 202 })));
    vi.stubGlobal("fetch", fetchMock);
    const d = await discover("uptime monitor", "auto", 5);
    expect(d.urls).toEqual([]);
    expect(d.unavailable.join(" ")).toMatch(/DuckDuckGo .*blocked, not empty/);
    expect(d.unavailable).toHaveLength(3);
    expect(d.notes.join(" ")).toMatch(/NOT searched/);
    const calls = fetchMock.mock.calls.length;
    expect((await discover("another question", "auto", 5)).unavailable).toHaveLength(3);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("falls through a blocked DuckDuckGo to an engine that answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("mojeek")) return res(`<a class="title" href="https://found.example/x">Found</a>`);
        return u.includes("duckduckgo") ? res(CHALLENGE, { status: 202 }) : res("", { ok: false, status: 0 });
      }),
    );
    expect(await discover("uptime monitor", "auto", 5)).toMatchObject({ via: "mojeek", urls: ["https://found.example/x"], unavailable: [] });
  });

  // Every web engine refuses; GitHub's search answers `github`.
  const blocked = (github: (q: string) => ReturnType<typeof res>) =>
    vi.fn(async (url: string) => {
      const u = new URL(String(url));
      if (u.host === "api.github.com") return github(u.searchParams.get("q")!);
      return res(CHALLENGE, { status: 202 });
    });
  const github = (mock: ReturnType<typeof blocked>) => mock.mock.calls.filter(([u]) => String(u).includes("api.github.com")).length;

  it("takes repositories from GitHub when every web engine refused, and still says the web was not searched", async () => {
    const mock = blocked((q) => res(JSON.stringify({ items: q.split(" ").length > 2 ? [] : [{ html_url: "https://github.com/a/uptime" }] })));
    vi.stubGlobal("fetch", mock);
    const d = await discover("uptime monitor webhook alternatives", "auto", 5, "uptime monitor webhook");
    expect(d).toMatchObject({ urls: ["https://github.com/a/uptime"], via: "github" });
    expect(d.unavailable).toHaveLength(3);
    expect(d.notes.join(" ")).toMatch(/open-source projects only/);
    expect(d.notes.join(" ")).toMatch(/NOT searched/);
    expect(github(mock)).toBe(2); // three words found nothing, two did
  });

  it("stops asking GitHub once its anonymous limit is reached", async () => {
    const mock = blocked(() => res("", { ok: false, status: 429 }));
    vi.stubGlobal("fetch", mock);
    const d = await discover("uptime monitor", "auto", 5, "uptime monitor webhook");
    expect(d.notes.join(" ")).toMatch(/limit for anonymous requests/);
    await discover("something else", "auto", 5, "status page");
    expect(github(mock)).toBe(1);
  });

  it("still reports a genuinely empty result page as empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (String(url).includes("duckduckgo") ? res("<html>No results.</html>") : res("", { ok: false, status: 0 }))),
    );
    const d = await discover("zxqv", "auto", 5);
    expect(d.unavailable).toEqual([]);
    expect(d.notes.join(" ")).toMatch(/returned no results/);
  });

  it("the oss angle does not claim there is no prior art when nobody was asked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => res(CHALLENGE, { status: 202 })),
    );
    const [oss] = await ossAngle(ctx());
    expect(oss!.notes.join(" ")).not.toMatch(/No comparable OSS projects found/);
    expect(oss!.unavailable!.length).toBeGreaterThan(0);
  });

  it("StackOverflow: a failed untagged retry is not `no questions matched`", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("tagged=") ? res(JSON.stringify({ items: [] }), { contentType: "application/json" }) : res("", { ok: false, status: 400 }),
      ),
    );
    const r = await stackoverflow("fastify webhook", 3, { tag: "fastify" });
    expect(r.notes.join(" ")).not.toMatch(/No StackOverflow questions matched/);
    expect(r.unavailable!.join(" ")).toMatch(/status 400/);
  });

  it("--offline asks nobody: no search engine, no StackOverflow, no issue API", async () => {
    const fetchMock = vi.fn(async () => res("{}", { contentType: "application/json" }));
    vi.stubGlobal("fetch", fetchMock);
    configureCache({ refresh: false, offline: true });
    const [oss] = await ossAngle(ctx());
    const so = await stackoverflow("fastify webhook", 3);
    for (const r of ["https://github.com/a/b", "https://gitlab.com/a/b"]) {
      const ref = resolveRepo(r);
      expect((await providerFor(ref.host).search(ref, "webhook retries", "issue", 3)).unavailable!.join(" ")).toMatch(/--offline/);
    }
    expect([...oss!.unavailable!, ...so.unavailable!].every((u) => u.includes("--offline"))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the previous dossier when nothing answered at all", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "construct-outage-"));
    try {
      const down = vi.fn(async () => res(CHALLENGE, { status: 202 }));
      const base = { ...ctx(), runDir, angles: ["market"] };
      vi.stubGlobal("fetch", down);
      // With nothing to lose, the outage itself is the dossier.
      const empty = await runResearch(base, "T0");
      expect(empty.kept).toBeUndefined();
      expect(readFileSync(empty.paths.evidenceMd, "utf8")).toMatch(/Incomplete/);

      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          String(url).includes("pinned.example") ? res("<p>uptime monitor for small teams, webhook alerts</p>") : res(CHALLENGE, { status: 202 }),
        ),
      );
      const first = await runResearch({ ...base, marketUrls: ["https://pinned.example/kept"] }, "T1");
      const files = () => readdirSync(first.dir).map((f) => [f, readFileSync(join(first.dir, f), "utf8")]);
      const before = files();

      vi.stubGlobal("fetch", down);
      const second = await runResearch(base, "T2");
      expect(second).toMatchObject({ kept: first.evidence.length, lost: [], evidence: [] });
      expect(second.meta.unavailable!.length).toBeGreaterThan(0);
      expect(files()).toEqual(before);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("keeps the previous dossier when the run was asked to search nothing", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "construct-nothing-"));
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => res("<p>uptime monitor for small teams, webhook alerts</p>")),
      );
      const base = { ...ctx(), runDir, angles: ["market"], webEngine: "host" as const };
      const first = await runResearch({ ...base, marketUrls: ["https://pinned.example/kept"] }, "T1");
      const before = readFileSync(first.paths.evidenceJson, "utf8");
      // `host` leaves the search to the agent, and `semantic` only ranks what others found.
      for (const over of [{}, { angles: ["semantic"] }]) {
        const r = await runResearch({ ...base, ...over }, "T2");
        expect(r).toMatchObject({ kept: first.evidence.length, lost: [] });
        expect(readFileSync(first.paths.evidenceJson, "utf8")).toBe(before);
      }
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("asks GitHub nothing when the public engines are switched off", async () => {
    const fetchMock = vi.fn(async (_url: string) => res(JSON.stringify({ results: [] }), { contentType: "application/json" }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("CONSTRUCT_ENGINES", "off");
    try {
      const d = await discover("a private idea", "auto", 5, "a private idea");
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("github"))).toEqual([]);
      expect(d.unavailable.join(" ")).toMatch(/CONSTRUCT_ENGINES/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a named page that cannot be read is missing evidence; a discovered one is a candidate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("good.example") ? res("<p>uptime monitor with webhook alerts</p>") : res("", { ok: false, status: 404 }),
      ),
    );
    const urls = ["https://good.example/1", "https://gone.example/2"];
    const named = await webFetchUrls(urls, "uptime webhook", 4, "market", true);
    expect(named.items.length).toBeGreaterThan(0);
    expect(named.unavailable).toHaveLength(1);
    expect(named.unavailable[0]).toContain("gone.example");
    expect((await webFetchUrls(urls, "uptime webhook", 4)).unavailable).toEqual([]);
    expect((await webFetchUrls(["https://gone.example/3"], "uptime webhook", 4)).unavailable).toHaveLength(1);
  });

  it("--offline does not send the query to the embedding server either", async () => {
    const fetchMock = vi.fn(async () => res(JSON.stringify({ embeddings: [[1, 0]] }), { contentType: "application/json" }));
    vi.stubGlobal("fetch", fetchMock);
    const results = [{ source: "market" as const, items: [{ source: "market" as const, title: "t", ref: "r", score: 3, snippet: "s" }], notes: [] }];
    configureCache({ refresh: false, offline: true });
    const r = await semanticRescore(results, "a private question");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ available: false, results });
    expect(r.notes.join(" ")).toMatch(/--offline/);
  });

  it("--offline wins over --refresh: a cached clone is read, never fetched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "construct-offline-git-"));
    const calls = join(dir, "git-calls");
    const { PATH, CONSTRUCT_REPO_DIR } = process.env;
    try {
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin", "git"), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 0\n`);
      chmodSync(join(dir, "bin", "git"), 0o755);
      const url = "https://example.invalid/a/b";
      const clone = join(dir, "repos", resolveRepo(url).slug);
      mkdirSync(join(clone, ".git"), { recursive: true });
      writeFileSync(join(clone, "README.md"), "# b\n\nAn uptime monitor with webhook alerts.\n");
      process.env.PATH = `${join(dir, "bin")}:${PATH}`;
      process.env.CONSTRUCT_REPO_DIR = join(dir, "repos");
      configureCache({ refresh: true, offline: true });
      const c = ctx();
      const [oss] = await ossAngle({ ...c, refresh: true, brief: { ...c.brief, ossSeeds: [url] } });
      expect(existsSync(calls) ? readFileSync(calls, "utf8") : "").not.toMatch(/fetch|clone|pull|ls-remote/);
      expect(oss!.items[0]!.snippet).toMatch(/webhook alerts/);
    } finally {
      process.env.PATH = PATH;
      if (CONSTRUCT_REPO_DIR === undefined) delete process.env.CONSTRUCT_REPO_DIR;
      else process.env.CONSTRUCT_REPO_DIR = CONSTRUCT_REPO_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records the outage in the dossier and names the citations it cost", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "construct-outage-"));
    try {
      const up = vi.fn(async (url: string) =>
        String(url).includes("pinned.example") ? res("<p>uptime monitor for small teams, webhook alerts</p>") : res(CHALLENGE, { status: 202 }),
      );
      vi.stubGlobal("fetch", up);
      const base = { ...ctx(), runDir, angles: ["market"] };
      const first = await runResearch({ ...base, marketUrls: ["https://pinned.example/a"] }, "T");
      expect(first.lost).toEqual([]);
      // The pin is gone but another page answers: a new dossier, and what it cost.
      const second = await runResearch({ ...base, marketUrls: ["https://pinned.example/b"] }, "T");
      expect(second.lost).toEqual(first.evidence.map((e) => e.id));
      expect(readFileSync(second.paths.evidenceMd, "utf8")).toMatch(/Incomplete: 3 source\(s\) could not be asked/);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});

describe("credentials in a URL never reach what construct writes", () => {
  afterEach(() => configureCache({ refresh: false, offline: false }));

  it("masks userinfo and secret query parameters, and nothing else", () => {
    expect(maskUrlSecrets("Could not clone https://user:p@ss@h.test/a/b: exit 128")).toBe("Could not clone https://***@h.test/a/b: exit 128");
    expect(maskUrlSecrets("https://tok3n@h.test/a.git")).toBe("https://***@h.test/a.git");
    expect(maskUrlSecrets("(https://h.test/p?page=2&access_token=abc&x=1)")).toBe("(https://h.test/p?page=2&access_token=***&x=1)");
    for (const same of ["https://medium.com/@user/post", "ssh://git@github.com/o/r.git", "git@github.com:o/r.git", "mail me@h.test", "https://h.test/?q=a@b"]) {
      expect(maskUrlSecrets(same)).toBe(same);
    }
  });

  it("in the dossier, the outcome, the gap report and the SRD", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "construct-secret-"));
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          throw new Error(`cannot fetch ${url}`);
        }),
      );
      configureCache({ refresh: false, offline: true });
      const seeds = ["https://user:MARKER@example.invalid/a/b", "https://user:MARKER@example.invalid/only"];
      const brief = {
        schemaVersion: 1,
        idea: "an uptime monitor",
        product: { problem: "outages go unseen" },
        goals: [],
        nonGoals: [],
        constraints: {},
        candidateTech: [],
        competitors: [],
        ossSeeds: seeds,
        featureWishlist: [{ title: "Webhook alerts" }],
        nfrPriorities: [],
        openQuestions: [],
        createdAt: "",
      };
      writeFileSync(join(runDir, "brief.json"), JSON.stringify(brief));
      const r = await runResearch(
        {
          brief,
          runDir,
          angles: ["market", "oss", "tech"],
          query: "",
          webEngine: "auto",
          semantic: false,
          perSource: 3,
          concurrency: 1,
          maxTech: 1,
          refresh: false,
          marketUrls: ["https://user:MARKER@page.invalid/x", "https://page.invalid/y?access_token=MARKER"],
          docsUrls: ["https://MARKER@docs.invalid/z"],
        },
        "T",
      );
      expect(r.meta.notes.join(" ")).toMatch(/Could not clone https:\/\/\*\*\*@example\.invalid\/a\/b/);
      expect(JSON.stringify(r)).not.toContain("MARKER");
      for (const f of readdirSync(r.dir)) expect(readFileSync(join(r.dir, f), "utf8"), f).not.toContain("MARKER");

      const gaps = analyzeRun(runDir);
      expect(JSON.stringify(gaps)).not.toContain("MARKER");
      expect(gaps.suggestions.filter((s) => s.startsWith("construct oss"))).toEqual([`construct oss --out ${runDir}`]);

      const { srd } = renderSRD(brief, [], { level: "light", out: join(runDir, "srd"), merge: true, generatedAt: "T" });
      expect(JSON.stringify(srd)).not.toContain("MARKER");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("in an excerpt and its reference, when the page was read", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { maskResult } = await import("../src/research/registry.js");
    const url = "https://user:MARKER@h.test/p";
    const masked = maskResult({
      source: "market",
      items: [{ source: "market", title: `Web — ${url}`, ref: url, location: `${url}#~1`, url, score: 1, snippet: `clone ${url}` }],
      notes: [url],
      unavailable: [url],
    });
    expect(JSON.stringify(masked)).not.toContain("MARKER");
    expect(masked.items[0]!.location).toBe("https://***@h.test/p#~1");
  });
});
