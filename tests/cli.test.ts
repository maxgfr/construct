import { describe, it, expect, vi, afterEach } from "vitest";
// `parseCli` is what `parseArgs` used to be: the tables and the exit policy
// are still this repo's; only the validating loop moved into the engine.
import { parseCli as parseArgs } from "../src/cli.js";

// parseArgs calls process.exit on help/version/errors; trap it so tests can
// assert without killing the runner.
function trapExit(fn: () => void): { exited: boolean; code: number | undefined } {
  const state = { exited: false, code: undefined as number | undefined };
  const exit = vi.spyOn(process, "exit").mockImplementation(((c?: number) => {
    state.exited = true;
    state.code = c;
    throw new Error("__exit__");
  }) as never);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    fn();
  } catch (e) {
    if ((e as Error).message !== "__exit__") throw e;
  } finally {
    exit.mockRestore();
  }
  return state;
}

afterEach(() => vi.restoreAllMocks());

describe("parseArgs", () => {
  it("parses init with flags", () => {
    const p = parseArgs(["init", "--idea", "a cool app", "--out", "./run"]);
    expect(p.command).toBe("init");
    expect(p.values.idea).toBe("a cool app");
    expect(p.values.out).toBe("./run");
  });

  it("parses research with angles and boolean flags", () => {
    const p = parseArgs(["research", "--out=run", "--angles=market,oss", "--semantic"]);
    expect(p.command).toBe("research");
    expect(p.values.angles).toBe("market,oss");
    expect(p.bools.has("semantic")).toBe(true);
  });

  it("parses tech with comma-listed --docs-url", () => {
    const p = parseArgs(["tech", "--out", "run", "--docs-url", "https://a.example/docs,https://b.example/docs"]);
    expect(p.command).toBe("tech");
    expect(p.values["docs-url"]).toBe("https://a.example/docs,https://b.example/docs");
  });

  it("collects the positional action for semantic", () => {
    const p = parseArgs(["semantic", "up"]);
    expect(p.command).toBe("semantic");
    expect(p.positional).toEqual(["up"]);
  });

  it("parses check with --min-grounding and --json", () => {
    const p = parseArgs(["check", "--out", "run", "--min-grounding", "70", "--json"]);
    expect(p.command).toBe("check");
    expect(p.values["min-grounding"]).toBe("70");
    expect(p.bools.has("json")).toBe(true);
  });

  it("parses check with --semantic --allow-unverified", () => {
    const p = parseArgs(["check", "--out", "run", "--semantic", "--allow-unverified"]);
    expect(p.bools.has("semantic")).toBe(true);
    expect(p.bools.has("allow-unverified")).toBe(true);
  });

  it("parses the brainstorm command with --merge", () => {
    const p = parseArgs(["brainstorm", "--out", "run", "--merge"]);
    expect(p.command).toBe("brainstorm");
    expect(p.values.out).toBe("run");
    expect(p.bools.has("merge")).toBe(true);
  });

  it("parses the analyze command", () => {
    const p = parseArgs(["analyze", "--out=run", "--json"]);
    expect(p.command).toBe("analyze");
    expect(p.values.out).toBe("run");
    expect(p.bools.has("json")).toBe(true);
  });

  it("parses verify with --app and its boolean flags", () => {
    const p = parseArgs(["verify", "--out", "run", "--app", "./app", "--run-tests", "--strict"]);
    expect(p.command).toBe("verify");
    expect(p.values.app).toBe("./app");
    expect(p.bools.has("run-tests")).toBe(true);
    expect(p.bools.has("strict")).toBe(true);
  });

  it("parses render with --no-design as a boolean flag", () => {
    const p = parseArgs(["render", "--out", "run", "--level", "complex", "--no-design"]);
    expect(p.command).toBe("render");
    expect(p.bools.has("no-design")).toBe(true);
  });

  it("parses render with --prd as a boolean flag", () => {
    const p = parseArgs(["render", "--out", "run", "--level", "complex", "--prd"]);
    expect(p.command).toBe("render");
    expect(p.bools.has("prd")).toBe(true);
  });

  it("exits on an unknown command", () => {
    expect(trapExit(() => parseArgs(["frobnicate"])).code).toBe(1);
  });

  it("exits on an unknown flag", () => {
    expect(trapExit(() => parseArgs(["render", "--bogus", "v"])).code).toBe(1);
  });

  // An ignored option reads as obeyed. The parser runs before any command does,
  // so a refusal here is one nothing was read, written or deleted for.
  it.each([
    ["init", "--idea", "x", "--offline"],
    ["init", "--idea", "x", "--list"],
    ["render", "--out", "r", "--json"],
    ["render", "--out", "r", "--offline"],
    ["check", "--out", "r", "--list"],
    ["verify", "--out", "r", "--offline"],
    ["review", "--out", "r", "--eco"],
    ["web", "--out", "r", "--seeds", "o/r"],
    ["web", "--out", "r", "--semantic"],
    ["oss", "--out", "r", "--url", "https://x.test"],
    ["so", "--out", "r", "--docs-url", "https://x.test"],
    ["cache", "clean", "--out", "r"],
    ["semantic", "down", "--json"],
    ["research", "--out", "r", "--force"],
  ])("exits 2 on an option the command does not take: %s %s %s %s", (...argv) => {
    expect(trapExit(() => parseArgs(argv)).code).toBe(2);
  });

  it("exits 0 on --version", () => {
    expect(trapExit(() => parseArgs(["--version"])).code).toBe(0);
  });

  // construct-ERR-1: web|oss|tech|so are print-only, so the top-level help must
  // not promise the `web --url` drill "grounds" — that role belongs to `research --url`.
  it("help does not claim the print-only `web --url` drill grounds evidence", () => {
    const chunks: string[] = [];
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("__exit__");
    }) as never);
    vi.spyOn(process.stdout, "write").mockImplementation(((s: unknown) => {
      chunks.push(String(s));
      return true;
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      parseArgs(["--help"]);
    } catch (e) {
      if ((e as Error).message !== "__exit__") throw e;
    } finally {
      exit.mockRestore();
    }
    const help = chunks.join("");
    expect(help).toMatch(/For 'web': specific page\(s\) to fetch/);
    expect(help).not.toMatch(/For 'web': specific page\(s\) to fetch \+ ground/);
    // --docs-url carries the SAME ERR-1 hazard: the standalone `tech` drill also
    // routes through the print-only printDrill (persists nothing), so the help
    // must not claim it "grounds directly" — grounding is `research --docs-url`,
    // which runs the tech angle → writeDossier → evidence.json.
    expect(help).toMatch(/For 'tech': docs page\(s\) to fetch \+ PRINT/);
    expect(help).not.toMatch(/For 'tech'\/'research': docs page\(s\) to fetch \+ ground/);
    expect(help).toMatch(/research --docs-url/);
  });
});
