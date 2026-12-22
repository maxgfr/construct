import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSRD, srdManifestPath } from "./srd.js";
import { buildPlanPath, derivePlan, mergePlan, loadPlan } from "./plan.js";
import { recordedFiles, writeTree, type Tree } from "./rendered.js";
import {
  renderVision,
  renderScope,
  renderFunctional,
  renderNonFunctional,
  renderSystemContext,
  renderDataModel,
  renderInterfaces,
  renderADR,
  renderLandscape,
  renderBuildPlan,
  renderTraceability,
  renderMergeBundle,
  renderFeaturePRD,
  renderPRDIndex,
  renderModulePRD,
  renderModulePrdIndex,
  renderDesignPrinciples,
  renderDesignTokens,
  renderDesignTokensJson,
  renderComponents,
  renderScreens,
  renderAccessibility,
  slugTitle,
} from "./templates.js";
import type { Brief, EvidenceItem, Level, SRD } from "./types.js";

export interface RenderResult {
  dir: string;
  files: string[];
  // Files in the places a render manages that construct did not write, or that
  // were edited since. They are left alone.
  kept: string[];
  srd: SRD;
}

export interface RenderOptions {
  level: Level;
  out: string;
  merge: boolean;
  generatedAt: string;
  // The design-system subtree renders at `complex` unless opted out. Light never
  // renders it. Default false (off) when unset.
  noDesign?: boolean;
  // Also emit requirements/prd/ — one standalone PRD per FR + an index. Default
  // false (off) when unset.
  prd?: boolean;
  // Explicit opt-out: delete an existing requirements/prd/ tree on a render
  // that doesn't pass --prd. Without it, such a render refuses rather than
  // silently destroying previously emitted per-FR PRDs.
  noPrd?: boolean;
}

// Deterministically render the SRD tree from a brief + the evidence dossier.
// Offline and pure apart from the filesystem write — same inputs (and the same
// injected generatedAt) produce byte-identical output.
export function renderSRD(brief: Brief, evidence: EvidenceItem[], opts: RenderOptions): RenderResult {
  // Design renders at complex unless opted out; light never renders it.
  const wantDesign = opts.level === "complex" && !opts.noDesign;
  const srd = buildSRD(brief, evidence, { level: opts.level, generatedAt: opts.generatedAt, design: wantDesign });
  return emitSRD(srd, { out: opts.out, merge: opts.merge, prd: opts.prd, noPrd: opts.noPrd });
}

// Re-emit the SRD tree from an already-built (or hand-edited) SRD manifest,
// WITHOUT rebuilding it from a brief + evidence. This is the enrich→re-render
// path: an author sharpens SRD.json (the gated source of truth) and re-renders
// the human-facing markdown tree from it, so the two never drift.
export function renderFromSRD(runDir: string, opts: { merge: boolean; prd: boolean; noPrd?: boolean }): RenderResult {
  const manifest = srdManifestPath(runDir);
  if (!existsSync(manifest)) {
    throw new Error(`No SRD.json in ${runDir} — render the SRD first (construct render), then edit it and re-run with --from-srd.`);
  }
  let srd: SRD;
  try {
    srd = JSON.parse(readFileSync(manifest, "utf8")) as SRD;
  } catch (e) {
    throw new Error(`SRD.json is unreadable: ${(e as Error).message}`);
  }
  // Light shape guards so a corrupt manifest fails with a domain message
  // instead of a raw TypeError deep inside a template.
  if (!Array.isArray(srd.functional) || !Array.isArray(srd.nonFunctional) || !srd.architecture || !Array.isArray(srd.architecture.adrs)) {
    throw new Error(`SRD.json in ${runDir} is not a valid SRD manifest (missing functional/nonFunctional/architecture).`);
  }
  return emitSRD(srd, { out: runDir, merge: opts.merge, prd: opts.prd, noPrd: opts.noPrd });
}

// Re-derive the traceability matrix from the SRD's live fields. The matrix is
// pure derived data (each FR → its NFRs/entities/interfaces/module + the
// components/screens that realise it); only the ADR column needs brief-level
// role classification we cannot reconstruct from the manifest, so that column is
// preserved from the row already stored for the FR (falling back to the primary
// stack ADR for a freshly added FR). Called on every emit so the enrich→re-emit
// path (`renderFromSRD`) keeps TRACEABILITY.md in sync with FUNCTIONAL.md /
// DATA-MODEL.md / INTERFACES.md instead of rendering a stale stored matrix. It
// is a no-op on a freshly built SRD (buildSRD already derived these), so full
// renders stay byte-identical.
function syncTraceability(srd: SRD): void {
  const priorAdrs = new Map((srd.traceability ?? []).map((r) => [r.fr, r.adrs]));
  const fallbackAdrs = srd.architecture.adrs.length ? [srd.architecture.adrs[0]!.id] : [];
  const design = srd.design;
  srd.traceability = srd.functional.map((fr) => {
    const row: import("./types.js").TraceRow = {
      fr: fr.id,
      nfrs: fr.nfrs,
      adrs: priorAdrs.get(fr.id) ?? fallbackAdrs,
      entities: fr.entities,
      interfaces: fr.interfaces,
    };
    if (design) {
      row.components = design.components.filter((c) => c.relatedFRs.includes(fr.id)).map((c) => c.name);
      row.screens = design.screens.filter((s) => s.relatedFRs.includes(fr.id)).map((s) => s.name);
    }
    if (fr.module) row.module = fr.module;
    return row;
  });
}

// Every file a render of this SRD writes, as text. Built whole before anything
// touches the disk: a manifest a template chokes on must leave the run as it was.
function buildTree(srd: SRD, out: string, opts: { merge: boolean; prd?: boolean }): Tree {
  const tree: Tree = new Map();
  // Normalise to a trailing newline so files are diff-clean and golden-stable.
  const add = (rel: string, content: string) => tree.set(rel, content.endsWith("\n") ? content : content + "\n");

  // Keep the derived matrix consistent with the (possibly hand-edited) FR fields
  // before anything reads it — TRACEABILITY.md and the persisted SRD.json both.
  syncTraceability(srd);

  add("00-overview/VISION.md", renderVision(srd));
  add("00-overview/SCOPE.md", renderScope(srd));
  add("requirements/FUNCTIONAL.md", renderFunctional(srd));
  if (opts.prd) {
    for (const fr of srd.functional) add(`requirements/prd/PRD-${fr.id}-${slugTitle(fr.title)}.md`, renderFeaturePRD(fr, srd));
    add("requirements/prd/README.md", renderPRDIndex(srd));
  }
  add("requirements/NON-FUNCTIONAL.md", renderNonFunctional(srd));
  add("architecture/SYSTEM-CONTEXT.md", renderSystemContext(srd));
  add("architecture/DATA-MODEL.md", renderDataModel(srd));
  add("architecture/INTERFACES.md", renderInterfaces(srd));
  for (const adr of srd.architecture.adrs) add(`architecture/decisions/${adr.id}-${slugTitle(adr.title)}.md`, renderADR(adr));
  add("competitive/LANDSCAPE.md", renderLandscape(srd));
  add("BUILD-PLAN.md", renderBuildPlan(srd));
  // Machine-readable build plan. Merge preserves the building agent's progress
  // (status, artifacts, tests, verify commands) across re-renders.
  add("BUILD-PLAN.json", JSON.stringify(mergePlan(loadPlan(out), derivePlan(srd)), null, 2));
  add("TRACEABILITY.md", renderTraceability(srd));

  // Module PRDs (modules mode): one PRD per declared module + an index. The
  // full FR blocks live here — FUNCTIONAL.md is the cross-module index.
  if (srd.modules?.length) {
    for (const m of srd.modules) add(`prd/${m.id}/PRD.md`, renderModulePRD(srd, m));
    add("prd/README.md", renderModulePrdIndex(srd));
  }

  // Design system (complex, not opted out): the design/ subtree + a
  // machine-readable token twin (mirrors SRD.json / BUILD-PLAN.json).
  if (srd.design) {
    add("design/PRINCIPLES.md", renderDesignPrinciples(srd.design));
    add("design/DESIGN-TOKENS.md", renderDesignTokens(srd.design));
    add("design/design-tokens.json", renderDesignTokensJson(srd.design));
    add("design/COMPONENTS.md", renderComponents(srd.design));
    add("design/SCREENS.md", renderScreens(srd.design));
    add("design/ACCESSIBILITY.md", renderAccessibility(srd.design));
  }

  // Machine-readable manifest (what `check` re-reads).
  add("SRD.json", JSON.stringify(srd, null, 2));
  if (opts.merge) add("SRD.md", renderMergeBundle(srd));
  return tree;
}

// What a render made before `.construct/rendered.json` existed left here, as far
// as the SRD.json on disk can tell; null when the folder was never rendered.
function earlierTree(out: string): Tree | null {
  if (!existsSync(srdManifestPath(out)) && !existsSync(buildPlanPath(out))) return null;
  try {
    return buildTree(JSON.parse(readFileSync(srdManifestPath(out), "utf8")) as SRD, out, { merge: true, prd: true });
  } catch {
    return new Map();
  }
}

// Write the full SRD tree from a built SRD model — shared by renderSRD (build
// then emit) and renderFromSRD (load then emit). ADR and PRD filenames come from
// titles, and the design, module and PRD subtrees can toggle off, so each render
// also removes what an earlier one wrote and this one does not (see rendered.ts).
function emitSRD(srd: SRD, opts: { out: string; merge: boolean; prd?: boolean; noPrd?: boolean }): RenderResult {
  const out = opts.out;

  // A render that doesn't re-pass --prd must not silently destroy previously
  // emitted per-FR PRDs.
  const recorded = recordedFiles(out);
  const hasPrds = recorded
    ? [...recorded.keys()].some((rel) => rel.startsWith("requirements/prd/") && existsSync(join(out, rel)))
    : existsSync(srdManifestPath(out)) && existsSync(join(out, "requirements", "prd"));
  if (!opts.prd && !opts.noPrd && hasPrds) {
    throw new Error("requirements/prd exists from a previous --prd render — re-run with --prd to regenerate it, or --no-prd to delete it deliberately.");
  }
  // The plan holds the build's progress: one that cannot be read would be
  // replaced by an empty one.
  if (existsSync(buildPlanPath(out)) && !loadPlan(out)) {
    throw new Error(`${buildPlanPath(out)} is unreadable, and rendering would reset the build progress it records — repair it, or delete it to start over.`);
  }

  const earlier = recorded ? null : earlierTree(out);
  const tree = buildTree(srd, out, opts);
  const kept = writeTree(out, tree, earlier);
  return { dir: out, files: [...tree.keys()], kept, srd };
}
