import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ResearchContext, SourceResult, SourceKind, EvidenceItem, DossierMeta } from "../types.js";
import { marketAngle } from "./market.js";
import { ossAngle } from "./oss.js";
import { techAngle } from "./tech.js";
import { semanticRescore } from "./semantic.js";
import { assignIds, dossierPaths, evidenceFingerprint, loadLedger, writeDossier } from "./dossier.js";
import type { DossierPaths } from "./dossier.js";
import { timeAngle, type AngleTiming } from "./metrics.js";
import { maskUrlSecrets } from "../util.js";

type AngleHandler = (ctx: ResearchContext) => Promise<SourceResult[]>;

const HANDLERS: Record<"market" | "oss" | "tech", AngleHandler> = {
  market: marketAngle,
  oss: ossAngle,
  tech: techAngle,
};

const ANGLE_SOURCE: Record<"market" | "oss" | "tech", SourceKind> = {
  market: "market",
  oss: "oss",
  tech: "docs",
};

// Run the selected research angles concurrently (each is independent — web/API/
// clone I/O overlaps), then optionally rescore by semantic similarity. A failing
// angle degrades to an empty result with an honest note, never aborts the run.
// Each angle runs inside its own metrics store so its wall-clock and network
// cost are attributable even though the angles overlap.
export async function runAngles(ctx: ResearchContext): Promise<{ results: SourceResult[]; notes: string[]; timings: AngleTiming[] }> {
  const active = ctx.angles.filter((a): a is "market" | "oss" | "tech" => a !== "semantic");
  const timings: AngleTiming[] = [];
  const settled = await Promise.all(
    active.map((a) =>
      timeAngle(a, timings, async () => {
        try {
          return await HANDLERS[a](ctx);
        } catch (e) {
          return [
            {
              source: ANGLE_SOURCE[a],
              items: [],
              notes: [`${a} angle failed: ${(e as Error).message}`],
              unavailable: [`${a} angle failed: ${(e as Error).message}`],
            },
          ];
        }
      }),
    ),
  );
  let results = settled.flat();
  const notes: string[] = [];

  if (ctx.semantic || ctx.angles.includes("semantic")) {
    const q = ctx.query || ctx.brief.idea;
    const s = await timeAngle("semantic", timings, () => semanticRescore(results, q));
    results = s.results;
    notes.push(...s.notes);
  }
  return { results: results.map(maskResult), notes: notes.map(maskUrlSecrets), timings };
}

/**
 * One source's result with every URL credential masked: what leaves an angle is
 * written to the dossier, printed, or handed to a model.
 */
export function maskResult(r: SourceResult): SourceResult {
  const mask = (s: string | undefined) => (s === undefined ? s : maskUrlSecrets(s));
  return {
    ...r,
    items: r.items.map((it) => ({
      ...it,
      title: maskUrlSecrets(it.title),
      ref: maskUrlSecrets(it.ref),
      snippet: maskUrlSecrets(it.snippet),
      ...(it.location === undefined ? {} : { location: mask(it.location) }),
      ...(it.url === undefined ? {} : { url: mask(it.url) }),
    })),
    notes: r.notes.map(maskUrlSecrets),
    ...(r.unavailable ? { unavailable: r.unavailable.map(maskUrlSecrets) } : {}),
  };
}

/**
 * Trim one source's evidence to the per-source budget.
 *
 * Two rules, both learned the hard way:
 *  - **Pinned items are never dropped.** A pin is a URL the operator proved
 *    useful and asked for by name; discarding it would undo the fold-in that
 *    added it. Pins can therefore push a source over its budget — deliberately.
 *  - **No silent cuts.** Whatever the budget drops is counted in a note, so a
 *    thin dossier reads as a thin dossier rather than as "that's all there was".
 */
export function capSource(r: SourceResult, perSource: number): SourceResult {
  const pinned = r.items.filter((i) => i.meta?.pinned);
  const rest = [...r.items.filter((i) => !i.meta?.pinned)].sort((a, b) => b.score - a.score);
  const room = Math.max(0, perSource - pinned.length);
  const kept = [...pinned, ...rest.slice(0, room)];
  const dropped = rest.length - Math.min(rest.length, room);
  const notes = [...r.notes];
  if (dropped > 0) {
    notes.push(
      `${r.source}: ${dropped} lower-scored item(s) dropped by the per-source budget (--per-source ${perSource}${pinned.length ? `, ${pinned.length} slot(s) held by pinned URLs` : ""}). Raise --per-source to keep more.`,
    );
  }
  return { ...r, items: kept, notes };
}

/** The evidence ids already on disk, or none when there is no readable dossier. */
function idsIn(dir: string): string[] {
  try {
    const prev = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8")) as { id?: unknown }[];
    return prev.map((e) => e?.id).filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

export interface ResearchOutcome {
  dir: string;
  evidence: EvidenceItem[];
  meta: DossierMeta;
  paths: DossierPaths;
  /** Ids the previous dossier held and this one does not: citations to them now dangle. */
  lost: string[];
  /**
   * Set when nothing was retrieved and the run already had a dossier: how many items
   * it holds. That dossier was left as it was and `meta` was not written.
   */
  kept?: number;
}

// Full research run: gather evidence across angles, cap per source, assign
// stable ids, and write the dossier to <runDir>/evidence. `builtAt` is injected
// so the run is deterministic in tests.
export async function runResearch(ctx: ResearchContext, builtAt: string): Promise<ResearchOutcome> {
  const { results, notes, timings } = await runAngles(ctx);
  const capped = results.map((r) => capSource(r, ctx.perSource));
  // Name the evidence from the run's existing ledger, so a re-run that pins new
  // URLs leaves every already-cited item on the id the SRD already quotes.
  const dir = join(ctx.runDir, "evidence");
  const ledger = loadLedger(dir);
  const evidence = assignIds(capped, ledger);
  const presentSources = [...new Set(evidence.map((e) => e.source))] as SourceKind[];
  const meta: DossierMeta = {
    idea: ctx.brief.idea,
    angles: ctx.angles,
    query: ctx.query || undefined,
    sources: presentSources,
    semantic: ctx.semantic || ctx.angles.includes("semantic"),
    evidenceCount: evidence.length,
    builtAt,
    notes: [...capped.flatMap((r) => r.notes), ...notes],
    timings,
    fingerprint: evidenceFingerprint(evidence),
  };
  const unavailable = [...new Set(capped.flatMap((r) => r.unavailable ?? []))];
  if (unavailable.length) meta.unavailable = unavailable;
  const previous = idsIn(dir);
  // Neither an outage nor a run that searched nothing (`semantic` alone, `host`
  // without a page) is a finding. Replacing evidence the SRD cites with nothing
  // would destroy the one good copy of it.
  if (!evidence.length && previous.length) {
    return { dir, evidence, meta, paths: dossierPaths(dir), lost: [], kept: previous.length };
  }
  const lost = previous.filter((id) => !evidence.some((e) => e.id === id));
  const paths = writeDossier(dir, evidence, meta, ledger);
  return { dir, evidence, meta, paths, lost };
}
