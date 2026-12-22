import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { constructAdapter } from "../src/mcp/adapter.js";
import { createServer, type JsonRpcMessage } from "../src/engine.js";
import { callTool, ToolError } from "../src/mcp/handlers.js";

// The handlers driven through the JSON-RPC core, in-process, against a real run
// folder. Nothing here reaches the network: `research` is the only tool that
// would, and it is not exercised.

let RUN: string;
const temps: string[] = [];

beforeAll(async () => {
  const base = mkdtempSync(join(tmpdir(), "con-mcp-"));
  temps.push(base);
  RUN = join(base, "run");
  // Going through callTool proves the allowWrite gate lets a write tool through.
  await callTool("construct_init", { idea: "a CLI that renames photos by EXIF date", out: RUN }, { allowWrite: true });
}, 120_000);

afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const server = createServer(constructAdapter());

async function rpc(msg: Omit<JsonRpcMessage, "jsonrpc">): Promise<JsonRpcMessage | undefined> {
  let out: JsonRpcMessage | undefined;
  await server.handle({ jsonrpc: "2.0", ...msg }, (m) => {
    out = m;
  });
  return out;
}

async function call(name: string, args: Record<string, unknown>): Promise<JsonRpcMessage> {
  return (await rpc({ id: 1, method: "tools/call", params: { name, arguments: args } }))!;
}

async function ok(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await call(name, args);
  const result = res.result as { content: { text: string }[]; isError?: boolean } | undefined;
  expect(res.error, `unexpected JSON-RPC error: ${JSON.stringify(res.error)}`).toBeUndefined();
  expect(result?.isError, `unexpected isError: ${result?.content?.[0]?.text}`).toBeFalsy();
  return JSON.parse(result!.content[0]!.text);
}

async function errorText(name: string, args: Record<string, unknown>): Promise<string> {
  const res = await call(name, args);
  const result = res.result as { content: { text: string }[]; isError?: boolean } | undefined;
  expect(result?.isError, "expected an isError tool result").toBe(true);
  return result!.content[0]!.text;
}

describe("lifecycle methods", () => {
  it("negotiates a protocol version and advertises all three primitives", async () => {
    const res = await rpc({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const r = res!.result as { serverInfo: { name: string }; capabilities: unknown };
    expect(r.serverInfo.name).toBe("construct");
    expect(r.capabilities).toEqual({
      tools: { listChanged: false },
      resources: { subscribe: false, listChanged: false },
      prompts: { listChanged: false },
    });
  });

  it("rejects an unknown method, an unknown tool and bad arguments as protocol errors", async () => {
    expect((await rpc({ id: 1, method: "resources/subscribe" }))!.error).toMatchObject({ code: -32601 });
    expect((await call("construct_nope", {})).error).toMatchObject({ code: -32602 });
    expect((await call("construct_read", { run: RUN })).error).toMatchObject({ code: -32602 });
  });
});

describe("init and status", () => {
  it("scaffolded a real run, and says the brief is a scaffold to interview into", async () => {
    // The single most important instruction this server gives: everything
    // downstream is only as good as the interview.
    const res = await ok("construct_status", { run: RUN });
    expect(res.brief).toBe(true);
    expect(String(res.next)).toContain("construct_research");
  });

  it("reports the next step honestly for a run with no evidence yet", async () => {
    const res = await ok("construct_status", { run: RUN });
    expect(String(res.next)).toMatch(/nothing is grounded yet/);
  });
});

describe("a run that already holds work", () => {
  it("construct_init refuses to replace an interview", async () => {
    const before = readFileSync(join(RUN, "brief.json"), "utf8");
    await expect(callTool("construct_init", { idea: "something else", out: RUN }, { allowWrite: true })).rejects.toThrow(ToolError);
    await expect(callTool("construct_init", { idea: "something else", out: RUN }, { allowWrite: true })).rejects.toThrow(/already exists/);
    expect(readFileSync(join(RUN, "brief.json"), "utf8")).toBe(before);
  });

  it("construct_research honours `offline`, keeps the dossier, and hands the network back", async () => {
    const run = join(mkdtempSync(join(tmpdir(), "con-mcp-offline-")), "run");
    temps.push(join(run, ".."));
    mkdirSync(join(run, "evidence"), { recursive: true });
    const fix = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
    writeFileSync(join(run, "brief.json"), fix("sample-brief.json"));
    writeFileSync(join(run, "evidence", "evidence.json"), fix("sample-evidence.json"));
    const fetchMock = vi.fn(async () => {
      throw new Error("network");
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await ok("construct_research", { run, offline: true, angles: ["market", "semantic"] });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(res.kept).toBe(JSON.parse(fix("sample-evidence.json")).length);
      expect((res.unavailable as string[]).join(" ")).toMatch(/--offline/);
      expect(readFileSync(join(run, "evidence", "evidence.json"), "utf8")).toBe(fix("sample-evidence.json"));

      // The switch is process-wide: it must not outlive the call that asked for it.
      await ok("construct_research_angle", { angle: "so", query: "fastify webhook" });
      expect(fetchMock).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("an offline research waits for an online probe instead of sharing its switch", async () => {
    let answer = () => {};
    const gate = new Promise<void>((r) => (answer = r));
    const fetchMock = vi.fn(async () => {
      await gate;
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const run = join(mkdtempSync(join(tmpdir(), "con-mcp-mode-")), "run");
      temps.push(join(run, ".."));
      await callTool("construct_init", { idea: "an uptime monitor", out: run }, { allowWrite: true });
      const online = callTool("construct_research_angle", { angle: "so", query: "fastify webhook" });
      let done = false;
      const offline = callTool("construct_research", { run, offline: true, angles: ["market", "tech"] }).then((r) => {
        done = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 50));
      expect(done).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      answer();
      const probe = fetchMock.mock.calls.length;
      expect((await online).text).toMatch(/status 404/);
      expect((await offline).text).toMatch(/--offline/);
      expect(fetchMock).toHaveBeenCalledTimes(probe);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("the structural gate", () => {
  it("says out loud that a green check is not a quality signal", async () => {
    const res = await ok("construct_check", { run: RUN });
    expect(String(res.note)).toMatch(/ADVISORY/);
    expect(String(res.note)).toMatch(/well-FORMED, not that it is well-researched/);
  });

  it("rejects a grounding threshold outside 0..1", async () => {
    expect(await errorText("construct_check", { run: RUN, min_grounding: 60 })).toMatch(/between 0 and 1/);
  });
});

describe("render and gate from a brief", () => {
  let run: string;
  beforeAll(() => {
    const base = mkdtempSync(join(tmpdir(), "con-mcp-render-"));
    temps.push(base);
    run = join(base, "run");
    mkdirSync(join(run, "evidence"), { recursive: true });
    const fix = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
    writeFileSync(join(run, "brief.json"), fix("sample-brief.json"));
    writeFileSync(join(run, "evidence", "evidence.json"), fix("sample-evidence.json"));
  });

  it("renders the first SRD, then re-emits it from SRD.json", async () => {
    expect(String((await ok("construct_status", { run })).next)).toContain("construct_render");
    const first = (await ok("construct_render", { run, level: "light" })) as { srd: { level: string } };
    expect(first.srd.level).toBe("light");
    const again = await ok("construct_render", { run, level: "complex" });
    expect(String(again.note)).toMatch(/ignored on a re-render/);
  });

  it("holds min_grounding to the share it was given", async () => {
    const r = (await ok("construct_check", { run, min_grounding: 1 })) as { ok: boolean; grounding: { threshold: number; actualPct: number } };
    expect(r.grounding.threshold).toBe(100);
    expect(r.grounding.actualPct).toBeLessThan(100);
    expect(r.ok).toBe(false);
  });
});

describe("a single-angle probe", () => {
  it("asks StackOverflow the question it was given, and reports an outage as one", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response("{}", { status: 400 });
      }),
    );
    try {
      const r = await ok("construct_research_angle", { angle: "so", query: "sqlite write lock contention" });
      expect(urls.some((u) => u.includes("stackexchange") && u.includes("sqlite"))).toBe(true);
      expect(r.items).toEqual([]);
      expect(String(r.unavailable)).toMatch(/StackOverflow search unavailable \(status 400\)/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("analyze", () => {
  it("reports what the run is thin on", async () => {
    const res = await ok("construct_analyze", { run: RUN });
    expect(res.run).toBe(RUN);
  });
});

describe("read", () => {
  it("returns a line window and reports the real total", async () => {
    const res = await ok("construct_read", { run: RUN, path: "brief.json", start_line: 1, end_line: 3 });
    expect(res.start_line).toBe(1);
    expect(String(res.content).split("\n").length).toBeLessThanOrEqual(3);
  });

  it("refuses a path outside the run", async () => {
    // Containment is the whole point: this server can be reached over HTTP.
    expect(await errorText("construct_read", { run: RUN, path: "/etc/passwd" })).toMatch(/outside the run/);
  });
});

describe("guardrails", () => {
  it("refuses the write tool unless the server allows writes", async () => {
    await expect(callTool("construct_init", { idea: "x", out: "/tmp/nope" })).rejects.toThrow(ToolError);
    await expect(callTool("construct_init", { idea: "x", out: "/tmp/nope" })).rejects.toThrow(/--allow-write/);
  });

  it("names the missing STEP when there is no run", async () => {
    const bare = mkdtempSync(join(tmpdir(), "con-bare-"));
    temps.push(bare);
    const msg = await errorText("construct_status", { run: bare });
    expect(msg).toMatch(/no run at/);
    expect(msg).toMatch(/construct_init/);
  });

  it("requires absolute paths", async () => {
    expect(await errorText("construct_status", { run: "relative/dir" })).toMatch(/must be an absolute path/);
    await expect(callTool("construct_init", { idea: "x", out: "rel" }, { allowWrite: true })).rejects.toThrow(/must be an absolute path/);
  });

  it("rejects an unknown research angle at the schema, before any network call", async () => {
    // The declared enum catches this, so it comes back as a protocol error
    // rather than a tool result — which is right, and cheaper: no fan-out
    // starts for a request the schema already forbids.
    expect((await call("construct_research", { run: RUN, angles: ["twitter"] })).error).toMatchObject({ code: -32602 });
  });

  it("uses the server's default run when the caller omits one", async () => {
    const withDefault = createServer(constructAdapter({ defaultRun: RUN }));
    let out: JsonRpcMessage | undefined;
    await withDefault.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "construct_status", arguments: {} } }, (m) => {
      out = m;
    });
    const result = out!.result as { content: { text: string }[]; isError?: boolean };
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text).brief).toBe(true);
  });
});
