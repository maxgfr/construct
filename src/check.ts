import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { join, relative, sep } from "node:path";
import { inlineCitations, reduceVerdicts, readSrdGeneratedAt, currentPairFingerprints, pairKey, reviewedScope } from "./review.js";
import { lintRequirements, formatFinding } from "./requirements-lint.js";
import { isDefaultNfrMetric, srdManifestPath } from "./srd.js";
import { hasWords, shellArg } from "./util.js";
import { REQUIRED_NFR, DESIGN_TOKEN_CATEGORIES, DESIGN_TOKENS_SEEDED_BANNER } from "./types.js";
import type { AcceptanceCriterion, CheckResult, SRD, EvidenceItem, CoverageReport, ClaimVerifyResult, ClaimVerdict, ClaimEvidencePair } from "./types.js";

// The design-system files render.ts writes when a design system is present.
// `check` requires them only when `srd.design` is set — a light/no-design SRD
// legitimately has none, so they stay out of the unconditional REQUIRED_FILES.
const DESIGN_REQUIRED_FILES = [
  "design/PRINCIPLES.md",
  "design/DESIGN-TOKENS.md",
  "design/design-tokens.json",
  "design/COMPONENTS.md",
  "design/SCREENS.md",
  "design/ACCESSIBILITY.md",
];

const REQUIRED_FILES = [
  "00-overview/VISION.md",
  "00-overview/SCOPE.md",
  "requirements/FUNCTIONAL.md",
  "requirements/NON-FUNCTIONAL.md",
  "TRACEABILITY.md",
  "SRD.json",
];

// The renderer emits an open decision as exactly `> 🧠 **Decide:** <question>`
// (templates.ts). Match that whole callout structure, NOT a bare 🧠 — otherwise a
// user who puts the glyph in a feature title or a design field (which the renderer
// threads verbatim into FUNCTIONAL.md, SCREENS.md, TRACEABILITY.md, design/*)
// would trip a false hard-fail. TODO/TBD/FIXME can also legitimately appear in a
// title ("Add a TODO list") — those stay an advisory nudge, never a hard failure.
const DECISION_RE = /^> 🧠 \*\*Decide:\*\*/m;
const PLACEHOLDER_RE = /\bTODO\b|\bTBD\b|\bFIXME\b/;

// Recursively list rendered .md files under a run dir, excluding the evidence
// dossier (its snippets legitimately contain arbitrary source text).
function mdFiles(runDir: string): string[] {
  const out: string[] = [];
  const stack = [runDir];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const abs = join(dir, name);
      let st: Stats;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      const rel = relative(runDir, abs).split(sep).join("/");
      if (st.isDirectory()) {
        // `evidence/` and `orchestration/` are RETRIEVED or GENERATED text, not
        // authored SRD prose. Scanning them made the gate judge its own inputs:
        // an evidence snippet containing "TODO" raised a phantom advisory, and a
        // snippet line beginning "> 🧠 **Decide:**" hard-failed the run on source
        // text nobody wrote.
        if (rel === "evidence" || rel === "orchestration" || name === ".construct") continue;
        stack.push(abs);
      } else if (name.endsWith(".md")) {
        // VERIFY.md is the claim↔evidence worklist — its body is raw evidence
        // digests, same reasoning as above.
        if (rel === "VERIFY.md") continue;
        out.push(rel);
      }
    }
  }
  return out.sort();
}

// Count brainstorm ideas still awaiting a decision (advisory only). Reads
// brainstorm.json directly so check has no dependency on the brainstorm module's
// merge logic; a missing/corrupt file just yields 0.
function countProposedIdeas(runDir: string): number {
  const p = join(runDir, "brainstorm.json");
  if (!existsSync(p)) return 0;
  try {
    const data = JSON.parse(readFileSync(p, "utf8")) as { ideas?: { status?: string }[] };
    return Array.isArray(data.ideas) ? data.ideas.filter((i) => i && i.status === "proposed").length : 0;
  } catch {
    return 0;
  }
}

export function loadEvidence(runDir: string): { evidence: EvidenceItem[]; note?: string } {
  const path = join(runDir, "evidence", "evidence.json");
  if (!existsSync(path)) {
    return { evidence: [], note: `No evidence/evidence.json — grounding coverage is 0 (run \`construct research\` to ground the SRD).` };
  }
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as unknown;
    // Drop malformed/null elements so a hand-edited dossier never crashes check.
    const evidence = Array.isArray(data)
      ? (data.filter(
          (e) => !!e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string" && typeof (e as { source?: unknown }).source === "string",
        ) as EvidenceItem[])
      : [];
    return { evidence };
  } catch (e) {
    return { evidence: [], note: `evidence.json unreadable: ${(e as Error).message}` };
  }
}

// Compute the advisory grounding coverage from the SRD model, cross-checked
// against the run's evidence ids. Never fails the build — informational only.
function computeCoverage(srd: SRD, evidence: EvidenceItem[]): CoverageReport & { citations: string[]; resolved: string[] } {
  const ids = new Set(evidence.map((e) => e.id));
  const referenced = new Set<string>();
  const note = (arr: string[]) => arr.forEach((id) => referenced.add(id));
  srd.functional.forEach((f) => note(f.rationaleEvidence));
  srd.nonFunctional.forEach((n) => note(n.rationaleEvidence));
  srd.architecture.adrs.forEach((a) => note(a.evidence));
  srd.competitive.competitors.forEach((c) => note(c.evidence));
  srd.competitive.oss.forEach((o) => note(o.evidence));
  // Build-plan risks carry inline [E#] citations too — count them so coverage,
  // dangling and uncited stay accurate.
  // So does every other prose field: an id written into a description, a metric
  // or an ADR's consequences is as much a citation as one in the structured array,
  // and a made-up one there used to be invisible to every gate.
  note(inlineCitations(JSON.stringify(srd)));

  const grounded = (arr: string[]) => arr.some((id) => ids.has(id));
  const frGrounded = srd.functional.filter((f) => grounded(f.rationaleEvidence)).length;
  const nfrGrounded = srd.nonFunctional.filter((n) => grounded(n.rationaleEvidence)).length;
  const adrGrounded = srd.architecture.adrs.filter((a) => grounded(a.evidence)).length;

  const citations = [...referenced].sort();
  const dangling = citations.filter((id) => !ids.has(id));
  const resolved = citations.filter((id) => ids.has(id));
  const uncited = evidence.map((e) => e.id).filter((id) => !referenced.has(id));

  return {
    frTotal: srd.functional.length,
    frGrounded,
    nfrTotal: srd.nonFunctional.length,
    nfrGrounded,
    adrTotal: srd.architecture.adrs.length,
    adrGrounded,
    dangling,
    uncited,
    citations,
    resolved,
  };
}

// Every claim↔evidence pair that OUGHT to carry an adjudicated verdict but does
// NOT — the UNION of the persisted worklist (VERIFY.todo.json) and the ledger's
// own verdicts[]. A non-empty result means the ledger was truncated (a row was
// deleted) or the worklist was never fully judged. Labels are "claimId·evidenceId".
//
// This is what lets `check --semantic` compare the two PERSISTED artifacts.
// Re-reducing verdicts[] alone can't catch a selectively-deleted row: a REFUTED
// pair stripped from verdicts[] simply disappears from the per-claim grouping and
// the claim silently vanishes — flipping a fail into a pass. Folding the worklist
// back in makes every dropped/unjudged pair visible.
//
// HONEST BOUNDARY: construct's pairs are AI-emitted at review time, so the gate
// can only cross-reference persisted artifacts. Deleting a pair from BOTH ledgers
// (verdicts[] AND the worklist), or a corrupt/absent worklist, is out of reach of
// a deterministic gate — we then fall back to ledger-only coverage (which still
// catches an in-place `verdict: null`), mirroring applyVerdicts' worklist tolerance.
function uncoveredPairs(runDir: string, verdicts: ClaimVerdict[]): string[] {
  const key = (c: string, e: string) => `${c}::${e}`;
  const label = new Map<string, string>();
  const adjudicated = new Set<string>();
  for (const v of verdicts) {
    if (!v || typeof v.claimId !== "string" || typeof v.evidenceId !== "string") continue;
    const k = key(v.claimId, v.evidenceId);
    label.set(k, `${v.claimId}·${v.evidenceId}`);
    if (v.verdict) adjudicated.add(k); // truthy == adjudicated, mirroring reduceVerdicts
  }
  const todoPath = join(runDir, "VERIFY.todo.json");
  if (existsSync(todoPath)) {
    try {
      const todo = JSON.parse(readFileSync(todoPath, "utf8")) as { pairs?: ClaimEvidencePair[] };
      for (const p of todo.pairs ?? []) {
        if (!p || typeof p.claimId !== "string" || typeof p.evidenceId !== "string") continue;
        label.set(key(p.claimId, p.evidenceId), `${p.claimId}·${p.evidenceId}`);
      }
    } catch {
      // Corrupt/unreadable worklist — can't be cross-referenced; fall back to
      // ledger-only coverage (the honest boundary above).
    }
  }
  const missing: string[] = [];
  for (const [k, l] of label) if (!adjudicated.has(k)) missing.push(l);
  return missing.sort();
}

// Fold the resolved claim-support record (VERIFY.json, written by `review
// --apply`) into a check result when `--semantic` is requested. Strictly
// additive: it can only ADD a failure, never relax the structural gate.
// FAIL-CLOSED: passing `--semantic` asserts the support gate actually engaged, so
//   - a missing/unreadable/verdict-less VERIFY.json fails the check, AND
//   - every pair the run PERSISTED (the VERIFY.todo.json worklist ∪ the
//     verdicts[] ledger) must carry an adjudicated verdict — an unjudged pair, or
//     one deleted from verdicts[] while the worklist still lists it, fails the
//     check (an unjudged/vanished claim must not green-light "every cited claim is
//     supported"),
// each downgradable only by `--allow-unverified`. The verdict itself is
// re-reduced from `verdicts[]` on every check — the persisted summary is never
// trusted, so a stale or hand-tampered `ok` can not green-light the gate.
function applySemantic(runDir: string, result: CheckResult, allowUnverified: boolean): void {
  const p = join(runDir, "VERIFY.json");
  const skip = (reason: string, hint: string) => {
    if (allowUnverified) {
      result.structural.warnings.push(`--semantic: ${reason} — ${hint}; semantic gate skipped (--allow-unverified).`);
    } else {
      result.semanticError = `${reason} — ${hint}, or pass --allow-unverified to degrade this to a warning.`;
      result.ok = false;
    }
  };
  if (!existsSync(p)) {
    skip("no VERIFY.json", "run `construct review` then `review --apply <verdicts.json>` first");
    return;
  }
  let sem: ClaimVerifyResult;
  try {
    sem = JSON.parse(readFileSync(p, "utf8")) as ClaimVerifyResult;
  } catch (e) {
    skip(`VERIFY.json is unreadable (${(e as Error).message})`, "re-run `review --apply <verdicts.json>` to regenerate it");
    return;
  }
  if (!Array.isArray(sem.verdicts)) {
    skip("VERIFY.json carries no verdicts[] (legacy or hand-edited)", "re-run `review --apply <verdicts.json>` to regenerate it");
    return;
  }

  // Staleness gate: verdicts adjudicated against a PREVIOUS render certify
  // claims that may no longer exist. A re-render renumbers FR/NFR ids and can
  // rewrite every criterion, so carrying old verdicts forward would green-light
  // an SRD nobody reviewed. A VERIFY.json with no stamp is pre-3.0 — warn rather
  // than fail, since it predates the contract.
  const srdAt = readSrdGeneratedAt(runDir);
  if (srdAt && sem.srdGeneratedAt && sem.srdGeneratedAt !== srdAt) {
    skip(
      `VERIFY.json was adjudicated against a different SRD (verdicts: ${sem.srdGeneratedAt}, current: ${srdAt})`,
      "the SRD was re-rendered since the review — re-run `construct review` and re-adjudicate",
    );
    return;
  }
  if (srdAt && !sem.srdGeneratedAt) {
    result.structural.warnings.push(
      "--semantic: VERIFY.json carries no SRD stamp (written before 3.0) — re-run `review --apply` to make staleness detectable.",
    );
  }

  // A citation that resolves to nothing never becomes a review pair, so no
  // verdict can cover it: an SRD citing only invented ids used to PASS as "every
  // cited claim is supported". Same for an SRD citing nothing at all — the gate
  // has not engaged, which is not a pass.
  const { dangling, citations } = result.coverage;
  if (dangling.length || !citations.length) {
    const reason = dangling.length
      ? `${dangling.length} citation(s) resolve to no evidence, so nothing supports them: ${dangling.slice(0, 8).join(", ")}${dangling.length > 8 ? ` (+${dangling.length - 8} more)` : ""}`
      : "the SRD cites no evidence, so there is no claim support to verify";
    skip(
      reason,
      dangling.length
        ? "fix or remove them (or re-run `construct research` to restore the dossier)"
        : "cite the evidence its claims rest on, then `construct review`",
    );
    if (!allowUnverified) return;
  }

  // Coverage gate, evaluated BEFORE trusting the reduction: a truncated/unjudged
  // ledger is not a trustworthy artifact, so (like a missing VERIFY.json) it
  // fails closed and shows NO semantic PASS block — unless --allow-unverified
  // degrades it to a warning while the reduction below still fails on any refuted
  // pair that IS present.
  const uncovered = uncoveredPairs(runDir, sem.verdicts);
  if (uncovered.length && !allowUnverified) {
    const shown = uncovered.slice(0, 5).join(", ");
    const more = uncovered.length > 5 ? ` (+${uncovered.length - 5} more)` : "";
    result.semanticError =
      `${uncovered.length} review pair(s) lack an adjudicated verdict in VERIFY.json: ${shown}${more} — ` +
      `a worklist pair was dropped from the ledger or was never judged. Adjudicate every pair and re-run ` +
      `\`construct review --apply <verdicts.json>\`, or pass --allow-unverified to degrade this to a warning.`;
    result.ok = false;
    return;
  }

  // Content-binding gate. `srdGeneratedAt` above only detects a NEW render — but
  // the documented workflow (edit SRD.json, `render --from-srd`) PRESERVES that
  // stamp, so an SRD whose claims were rewritten after the review kept certifying
  // on the old verdicts. Re-derive every pair's fingerprint from the CURRENT
  // SRD + dossier and compare it to what each verdict was bound to:
  //   - `stale`   — the claim text or the cited evidence changed since the review,
  //   - `unbound` — the verdict carries no fingerprint at all (a pre-fingerprint
  //     VERIFY.json, or a hand-edited one), so nothing ties it to what it judged,
  //   - `unreviewed` — the SRD now cites a pair that is in neither the ledger nor
  //     the worklist's scope, i.e. a claim/citation added after the review.
  // All three fail closed, all three are downgradable by --allow-unverified — a
  // legacy ledger is reported explicitly rather than silently read as assurance.
  const current = currentPairFingerprints(runDir);
  const stale: string[] = [];
  const unbound: string[] = [];
  const known = new Set<string>();
  for (const v of sem.verdicts) {
    if (!v || typeof v.claimId !== "string" || typeof v.evidenceId !== "string") continue;
    const label = `${v.claimId}·${v.evidenceId}`;
    known.add(pairKey(v.claimId, v.evidenceId));
    if (typeof v.fingerprint !== "string" || !v.fingerprint || !current) unbound.push(label);
    else if (current.get(pairKey(v.claimId, v.evidenceId)) !== v.fingerprint) stale.push(label);
  }
  // The worklist's scope covers the pairs an explicit `--max-review` cap dropped:
  // those stay transparently unadjudicated (VERIFY.md names them), they are not
  // treated as an SRD that changed under the review.
  for (const k of reviewedScope(runDir)) known.add(k);
  const unreviewed = current ? [...current.keys()].filter((k) => !known.has(k)).sort() : [];
  const list = (labels: string[]) => {
    const shown = labels.slice(0, 5).join(", ");
    return `${shown}${labels.length > 5 ? ` (+${labels.length - 5} more)` : ""}`;
  };
  const label = (keys: string[]) => list(keys.map((k) => k.replace("::", "·")));
  if (stale.length && !allowUnverified) {
    result.semanticError =
      `${stale.length} adjudicated pair(s) judge claim/evidence content that has CHANGED since the review: ${list(stale)} — ` +
      `a claim or its cited evidence was edited after the verdicts were recorded (SRD.generatedAt does not move on \`render --from-srd\`). ` +
      `Re-run \`construct review\` and re-adjudicate the refreshed worklist, or pass --allow-unverified to degrade this to a warning.`;
    result.ok = false;
    return;
  }
  if (unbound.length && !allowUnverified) {
    result.semanticError =
      `${unbound.length} verdict(s) in VERIFY.json carry no claim fingerprint: ${list(unbound)} — ` +
      `written before the content-binding contract (or hand-edited), so they cannot be tied to the claims and evidence they judged. ` +
      `Re-run \`construct review\` then \`review --apply <verdicts.json>\` to re-bind them, or pass --allow-unverified to degrade this to a warning.`;
    result.ok = false;
    return;
  }
  if (unreviewed.length && !allowUnverified) {
    result.semanticError =
      `${unreviewed.length} claim↔evidence pair(s) the SRD cites were never part of a review: ${label(unreviewed)} — ` +
      `a claim or a citation was added after the worklist was generated, so no verdict covers it. ` +
      `Re-run \`construct review\` and adjudicate the refreshed worklist, or pass --allow-unverified to degrade this to a warning.`;
    result.ok = false;
    return;
  }

  const reduced = reduceVerdicts(sem.verdicts);
  if (reduced.ok !== sem.ok) {
    result.structural.warnings.push("VERIFY.json's persisted summary disagreed with its verdicts — recomputed at check time.");
  }
  result.semantic = { ...reduced, verdicts: sem.verdicts };
  if (!reduced.ok) result.ok = false;
  if (uncovered.length) {
    // Reached only with --allow-unverified: the coverage gap is forgiven but still
    // surfaced loudly.
    result.structural.warnings.push(
      `--semantic: ${uncovered.length} review pair(s) lack an adjudicated verdict (a worklist pair was dropped or never judged); coverage gate skipped (--allow-unverified).`,
    );
  }
  // Same for the binding gaps — forgiven only explicitly, never silently. The
  // reduction above still fails on any refuted/unsupported pair that IS present.
  if (stale.length) {
    result.structural.warnings.push(
      `--semantic: ${stale.length} pair(s) were adjudicated against content that has since CHANGED (${list(stale)}); staleness gate skipped (--allow-unverified).`,
    );
  }
  if (unbound.length) {
    result.structural.warnings.push(
      `--semantic: ${unbound.length} verdict(s) carry no claim fingerprint (${list(unbound)}), so they cannot be bound to what they judged; binding gate skipped (--allow-unverified).`,
    );
  }
  if (unreviewed.length) {
    result.structural.warnings.push(
      `--semantic: ${unreviewed.length} cited pair(s) were never part of a review (${label(unreviewed)}); coverage of new claims skipped (--allow-unverified).`,
    );
  }
}

// One error per criterion with an empty given, when or then.
function blankCriteria(owner: string, acceptance: AcceptanceCriterion[]): string[] {
  return acceptance.flatMap((a, i) => {
    const blank = (["given", "when", "then"] as const).filter((k) => !hasWords(a?.[k]));
    return blank.length ? [`${owner} acceptance #${i + 1} has no ${blank.join("/")} — write the criterion or remove it.`] : [];
  });
}

// Structural validation for the optional design system. Additive: it only runs
// when `srd.design` is present, so a light/no-design SRD is validated exactly as
// before. Mirrors the FR/NFR/ADR rules: references must resolve, the required
// token categories must be present, and the accessibility contract must be real.
function checkDesign(runDir: string, srd: SRD, errors: string[], warnings: string[]): void {
  const ds = srd.design;
  if (!ds) return;

  for (const f of DESIGN_REQUIRED_FILES) {
    if (!existsSync(join(runDir, f))) errors.push(`Missing required design file: ${f} (re-render at --level complex).`);
  }

  const frIds = new Set(srd.functional.map((f) => f.id));
  if (ds.components.length === 0) errors.push("Design system has no components — a complex SRD's design must name its UI components.");
  for (const c of ds.components) {
    for (const id of c.relatedFRs) if (!frIds.has(id)) errors.push(`Component "${c.name}" references unknown requirement "${id}".`);
  }
  for (const s of ds.screens) {
    for (const id of s.relatedFRs) if (!frIds.has(id)) errors.push(`Screen "${s.name}" references unknown requirement "${id}".`);
  }
  for (const fl of ds.flows) {
    for (const id of fl.frIds) if (!frIds.has(id)) errors.push(`User flow "${fl.name}" references unknown requirement "${id}".`);
  }

  const tokenCats = new Set(ds.tokens.map((t) => t.category.toLowerCase()));
  for (const cat of DESIGN_TOKEN_CATEGORIES) {
    if (!tokenCats.has(cat)) errors.push(`Design tokens are missing the required category: ${cat}.`);
  }

  if (!ds.accessibility.standard.trim()) errors.push("Design system has no accessibility target standard.");
  if (ds.accessibility.requirements.length === 0) errors.push("Design system has no accessibility requirements.");
  for (const r of ds.accessibility.requirements) {
    if (!r.acceptance.length) errors.push(`Accessibility requirement ${r.id} has no acceptance criteria.`);
    errors.push(...blankCriteria(`Accessibility requirement ${r.id}`, r.acceptance));
  }

  // Advisory: tokens still carry the renderer's seeded-default banner — complete
  // but not yet tuned to the brand. Renderer-only string → zero false positives.
  const tokenDoc = join(runDir, "design", "DESIGN-TOKENS.md");
  if (existsSync(tokenDoc) && readFileSync(tokenDoc, "utf8").includes(DESIGN_TOKENS_SEEDED_BANNER)) {
    warnings.push("Design tokens are still seeded defaults — replace them with the product's real brand values (see references/design-system-authoring.md).");
  }
}

// Structural validation for the module partition (modules mode). Additive: it
// only runs when `srd.modules` is present, so a plain SRD is validated exactly
// as before. Modules mode is all-or-nothing — every FR must belong to a declared
// module, every declared module must have its rendered PRD, and the dependency
// graph must resolve.
function checkModules(runDir: string, srd: SRD, errors: string[], warnings: string[]): void {
  const mods = srd.modules;
  if (!mods?.length) return;

  const moduleIds = new Set(mods.map((m) => m.id));
  if (!existsSync(join(runDir, "prd", "README.md"))) {
    errors.push(`Missing required module-PRD index: prd/README.md (re-render).`);
  }
  for (const m of mods) {
    if (!existsSync(join(runDir, "prd", m.id, "PRD.md"))) {
      errors.push(`Missing required module PRD: prd/${m.id}/PRD.md (re-render).`);
    }
    for (const dep of m.dependsOn) {
      if (!moduleIds.has(dep)) errors.push(`module "${m.id}" depends on unknown module "${dep}".`);
    }
    if (!srd.functional.some((f) => f.module === m.id)) {
      warnings.push(`module "${m.id}" has no requirements — its PRD is empty (assign features or drop the module).`);
    }
  }
  for (const fr of srd.functional) {
    if (!fr.module) errors.push(`${fr.id} has no module — modules mode is all-or-nothing (assign every feature to a module).`);
    else if (!moduleIds.has(fr.module)) errors.push(`${fr.id} references unknown module "${fr.module}".`);
  }
}

// The dual gate. `ok` reflects the hard structural/buildability gate, AND the
// opt-in grounding threshold when the caller passes `minGrounding` (the
// advisory coverage report itself never flips `ok`). With `opts.semantic`, ALSO
// folds in the VERIFY.json claim-support verdicts (fails on a refuted/unsupported
// claim) — additive: plain `check` (no opts) is byte-for-byte unchanged.
export function checkRun(runDir: string, opts: { minGrounding?: number; semantic?: boolean; allowUnverified?: boolean } = {}): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const emptyCoverage: CoverageReport & { citations: string[]; resolved: string[] } = {
    frTotal: 0,
    frGrounded: 0,
    nfrTotal: 0,
    nfrGrounded: 0,
    adrTotal: 0,
    adrGrounded: 0,
    dangling: [],
    uncited: [],
    citations: [],
    resolved: [],
  };

  // Required files.
  for (const f of REQUIRED_FILES) {
    if (!existsSync(join(runDir, f))) errors.push(`Missing required file: ${f} (run \`construct render --out ${shellArg(runDir)}\`).`);
  }

  const manifest = srdManifestPath(runDir);
  if (!existsSync(manifest)) {
    errors.push(`No SRD.json in ${runDir} — render the SRD first.`);
    return { ok: false, structural: { ok: false, errors, warnings }, coverage: emptyCoverage };
  }
  let srd: SRD;
  try {
    srd = JSON.parse(readFileSync(manifest, "utf8")) as SRD;
  } catch (e) {
    errors.push(`SRD.json is unreadable: ${(e as Error).message}`);
    return { ok: false, structural: { ok: false, errors, warnings }, coverage: emptyCoverage };
  }

  // Unresolved decisions (🧠) hard-fail; stray placeholder words only warn.
  for (const rel of mdFiles(runDir)) {
    const text = readFileSync(join(runDir, rel), "utf8");
    if (DECISION_RE.test(text)) errors.push(`Unresolved decision (🧠) in ${rel} — resolve it before the SRD is complete.`);
    else if (PLACEHOLDER_RE.test(text)) warnings.push(`Possible leftover placeholder (TODO/TBD/FIXME) in ${rel} — confirm it is intentional.`);
  }
  if (srd.openQuestions.length) {
    errors.push(`${srd.openQuestions.length} open decision(s) unresolved in the brief — resolve them (into ADRs/requirements) before the SRD is complete.`);
  }

  // Reference closure: collect declared names/ids.
  const entityNames = new Set(srd.architecture.dataModel.map((e) => e.name));
  const interfaceNames = new Set(srd.architecture.interfaces.map((i) => i.name));
  const nfrIds = new Set(srd.nonFunctional.map((n) => n.id));

  // Requirement titles must be unique. BUILD-PLAN progress is merged across
  // re-renders by lowercased feature title (plan.ts taskKey), so two FRs sharing
  // a title collapse into one entry: they get each other's `status`, `artifacts`
  // and `tests`, and one of them silently reads as built. SKILL.md warned about
  // this in prose; nothing enforced it. Enforce it here, where it is cheap to
  // fix (rename a feature) rather than in the build, where it corrupts progress.
  const titleSeen = new Map<string, string>();
  const idSeen = new Set<string>();
  for (const fr of srd.functional) {
    if (idSeen.has(fr.id)) errors.push(`${fr.id} is the id of two requirements ("${fr.title}" repeats it) — only one of them gets a build task. Renumber one.`);
    idSeen.add(fr.id);
    const key = fr.title.trim().toLowerCase();
    const first = titleSeen.get(key);
    if (first) {
      errors.push(`${fr.id} repeats the title of ${first} ("${fr.title}") — BUILD-PLAN progress is keyed by title, so duplicates share one task. Rename one.`);
    } else {
      titleSeen.set(key, fr.id);
    }
  }

  // Functional requirements: acceptance + reference closure.
  for (const fr of srd.functional) {
    if (!fr.acceptance.length) errors.push(`${fr.id} has no acceptance criteria.`);
    // An empty criterion counts as a row but tells a builder nothing to build or test.
    errors.push(...blankCriteria(fr.id, fr.acceptance));
    for (const e of fr.entities) if (!entityNames.has(e)) errors.push(`${fr.id} references unknown entity "${e}".`);
    for (const i of fr.interfaces) if (!interfaceNames.has(i)) errors.push(`${fr.id} references unknown interface "${i}".`);
    for (const n of fr.nfrs) if (!nfrIds.has(n)) errors.push(`${fr.id} references unknown NFR "${n}".`);
  }
  // Zero FRs is a HARD failure, not a nudge: the gate certifies a *buildable*
  // SRD, and a document with nothing to build is incomplete by definition. It
  // also keeps the gate consistent — one FR missing acceptance criteria fails,
  // so an SRD missing every FR must fail too (else the SKILL.md "loop until
  // check passes" terminates on an empty scaffold).
  if (srd.functional.length === 0) {
    errors.push("No functional requirements — an SRD must specify at least one. Capture features in the brief (featureWishlist) and re-render.");
  }

  // Advisory enrichment nudges (never fail the gate): point the author at the
  // parts a deterministic render leaves generic.
  const noTrace = srd.functional.filter((fr) => fr.entities.length === 0 && fr.interfaces.length === 0).length;
  if (noTrace) {
    warnings.push(
      `${noTrace} functional requirement(s) have no data/interface traceability — fill DATA-MODEL.md / INTERFACES.md and set FR.entities/interfaces.`,
    );
  }
  if (srd.level === "complex" && srd.architecture.dataModel.length === 0) {
    warnings.push("Data model is empty — a complex SRD should name its core entities.");
  }

  // Required NFR categories for the level.
  const presentCats = new Set(srd.nonFunctional.map((n) => n.category.toLowerCase()));
  for (const cat of REQUIRED_NFR[srd.level]) {
    if (!presentCats.has(cat)) errors.push(`Missing required NFR category for level "${srd.level}": ${cat}.`);
  }

  // ADRs well-formed.
  for (const a of srd.architecture.adrs) {
    if (!a.context.trim() || !a.decision.trim() || !a.consequences.trim()) {
      errors.push(`ADR ${a.id} ("${a.title}") is missing context/decision/consequences.`);
    }
    if (a.status !== "proposed" && a.status !== "accepted") {
      errors.push(`ADR ${a.id} has invalid status "${a.status}".`);
    }
  }

  // Design system (only when present) — additive structural gate.
  checkDesign(runDir, srd, errors, warnings);

  // Module partition (only when present) — additive structural gate.
  checkModules(runDir, srd, errors, warnings);

  // Requirement quality, anchored to ISO/IEC/IEEE 29148:2018 (see
  // requirements-lint.ts for the two families and why their severities differ).
  //
  // SCAFFOLD findings are text only the renderer emits — zero false positives,
  // so at `complex` (the level that certifies build-readiness) they HARD-FAIL,
  // and at `light` they nudge. VAGUE findings are a heuristic over hand-written
  // prose and always warn: a heuristic that blocks a build is a heuristic people
  // learn to route around.
  const lint = lintRequirements(srd);
  const scaffold = lint.filter((f) => f.kind === "scaffold");
  const vague = lint.filter((f) => f.kind === "vague");
  if (scaffold.length) {
    const head = `${scaffold.length} requirement(s) still carry the renderer's scaffold — author them before this SRD certifies anything (see references/requirements-rubric.md).`;
    const lines = [head, ...scaffold.slice(0, 10).map((f) => `    ${formatFinding(f)}`)];
    if (scaffold.length > 10) lines.push(`    … and ${scaffold.length - 10} more.`);
    const msg = lines.join("\n");
    if (srd.level === "complex") errors.push(msg);
    else warnings.push(msg);
  }
  if (vague.length) {
    const lines = [
      `${vague.length} acceptance criterion/criteria are not verifiable as written (see references/forbidden-patterns.md).`,
      ...vague.slice(0, 10).map((f) => `    ${formatFinding(f)}`),
    ];
    if (vague.length > 10) lines.push(`    … and ${vague.length - 10} more.`);
    warnings.push(lines.join("\n"));
  }
  // Advisory, not hard: a default CAN be the right target. But "99.9%" or
  // "p95 < 300 ms" came from the renderer, not from the brief or the dossier, and
  // unmarked it reads as a requirement somebody chose.
  const templated = srd.nonFunctional.filter((n) => isDefaultNfrMetric(n)).map((n) => n.id);
  if (templated.length) {
    warnings.push(
      `${templated.length} NFR metric(s) are still generic placeholders or the renderer's default figures, which nobody asked for (${templated.join(", ")}) — ` +
        `set targets that come from the brief or the evidence (see references/acceptance-criteria.md).`,
    );
  }

  // Advisory: an unmerged brainstorm still has undecided ideas. Never gates —
  // brainstorm is optional and pre-brief.
  const proposedIdeas = countProposedIdeas(runDir);
  if (proposedIdeas > 0) {
    warnings.push(`brainstorm: ${proposedIdeas} idea(s) still 'proposed' — adjudicate (kept/parked/rejected) and run \`construct brainstorm --merge\`.`);
  }

  // Advisory grounding coverage.
  const { evidence, note } = loadEvidence(runDir);
  if (note) warnings.push(note);
  const coverage = computeCoverage(srd, evidence);
  if (coverage.dangling.length) {
    warnings.push(`Grounding: ${coverage.dangling.length} citation(s) do not resolve to evidence.json: ${coverage.dangling.join(", ")}.`);
  }

  const structuralOk = errors.length === 0;

  // Opt-in grounding gate: a single percentage over every groundable claim.
  // Off by default — the advisory semantics above are untouched without the flag.
  let grounding: CheckResult["grounding"];
  if (opts.minGrounding !== undefined) {
    const total = coverage.frTotal + coverage.nfrTotal + coverage.adrTotal;
    const grounded = coverage.frGrounded + coverage.nfrGrounded + coverage.adrGrounded;
    // The verdict compares the counts, never a rounded figure: 10 of 15 is 66.67 %,
    // which is not 67 %. The epsilon only absorbs a threshold like 0.07 * 100. The
    // percentage shown is cut, not rounded up, so it cannot contradict the verdict.
    const reached = grounded * 100 >= opts.minGrounding * total - 1e-9;
    const actualPct = total === 0 ? 0 : Math.floor((grounded * 10000) / total) / 100;
    grounding = { threshold: opts.minGrounding, actualPct, ok: total === 0 ? opts.minGrounding === 0 : reached };
  }

  const ok = structuralOk && (grounding?.ok ?? true);
  const result: CheckResult = { ok, structural: { ok: structuralOk, errors, warnings }, coverage, grounding };
  if (opts.semantic) {
    applySemantic(runDir, result, opts.allowUnverified ?? false);
  } else if (coverage.resolved.length > 0) {
    // Citations exist but the support gate never engaged — surface it loudly
    // (advisory): a citation proves nothing until the review adjudicates it.
    const citedClaims = coverage.frGrounded + coverage.nfrGrounded + coverage.adrGrounded;
    result.semanticSkipped = { citedClaims, verifyExists: existsSync(join(runDir, "VERIFY.json")) };
  }
  return result;
}

function pct(part: number, total: number): string {
  if (total === 0) return "n/a";
  return `${Math.floor((part * 100) / total)}%`;
}

export function formatCheckReport(r: CheckResult, runDir: string): string {
  const lines: string[] = [];
  lines.push(`construct check: ${runDir}`);
  lines.push(``);
  lines.push(`Structural gate (hard):`);
  for (const e of r.structural.errors) lines.push(`  ✗ ${e}`);
  for (const w of r.structural.warnings) lines.push(`  ⚠ ${w}`);
  lines.push(r.structural.ok ? `  ✓ SRD is structurally complete` : `  ✗ SRD is NOT structurally complete`);
  lines.push(``);
  const c = r.coverage;
  const advisory = r.grounding ? "advisory detail" : "advisory — does not fail the build";
  lines.push(`Grounding coverage (${advisory}):`);
  lines.push(`  functional:     ${c.frGrounded}/${c.frTotal} grounded (${pct(c.frGrounded, c.frTotal)})`);
  lines.push(`  non-functional: ${c.nfrGrounded}/${c.nfrTotal} grounded (${pct(c.nfrGrounded, c.nfrTotal)})`);
  lines.push(`  decisions:      ${c.adrGrounded}/${c.adrTotal} grounded (${pct(c.adrGrounded, c.adrTotal)})`);
  lines.push(`  citations: ${c.citations.length} · resolved: ${c.resolved.length} · dangling: ${c.dangling.length} · uncited evidence: ${c.uncited.length}`);
  if (r.grounding) {
    const g = r.grounding;
    lines.push(``);
    lines.push(`Grounding gate (opt-in --min-grounding ${g.threshold}):`);
    lines.push(
      g.ok
        ? `  ✓ PASS — ${g.actualPct}% of groundable claims are grounded (threshold ${g.threshold}%)`
        : `  ✗ FAIL — ${g.actualPct}% of groundable claims are grounded, below the ${g.threshold}% threshold`,
    );
  }
  if (r.semanticSkipped) {
    const s = r.semanticSkipped;
    lines.push(``);
    lines.push(`Semantic gate: SKIPPED`);
    lines.push(`  ⚠ ${s.citedClaims} cited claim(s) were never adversarially verified — a citation`);
    lines.push(
      s.verifyExists
        ? `    proves nothing until reviewed. A VERIFY.json exists — re-run with --semantic to gate on it.`
        : `    proves nothing until reviewed. Run \`construct review --out <run>\`, adjudicate the`,
    );
    if (!s.verifyExists) lines.push(`    worklist, then \`construct check --semantic\`.`);
  }
  if (r.semanticError) {
    lines.push(``);
    lines.push(`Semantic claim-support gate (--semantic):`);
    lines.push(`  ✗ FAIL — ${r.semanticError}`);
  }
  if (r.semantic) {
    const s = r.semantic;
    lines.push(``);
    lines.push(`Semantic claim-support gate (--semantic):`);
    lines.push(`  supported ${s.supported} · partial ${s.partial} · refuted ${s.refuted} · unsupported ${s.unsupported}`);
    for (const f of s.failures.slice(0, 8)) lines.push(`  ✗ ${f.claimId} (${f.evidenceId}): ${f.verdict}`);
    lines.push(
      !s.ok
        ? `  ✗ FAIL — a claim is refuted or unsupported by its cited evidence`
        : s.unadjudicated?.length
          ? `  ✓ PASS — no refuted/unsupported claims (${s.unadjudicated.length} still unadjudicated)`
          : `  ✓ PASS — every cited claim is supported by its evidence`,
    );
  }
  return lines.join("\n");
}
