import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidenceItem, RawItem, SourceResult, DossierMeta, SourceKind, IdLedger } from "../types.js";
import { ID_LEDGER_SCHEMA_VERSION } from "../types.js";
import { writeFileAtomic } from "../engine.js";

// Canonical ordering so evidence ids are stable and grouped predictably,
// regardless of which order the angles finished in.
const SOURCE_ORDER: SourceKind[] = ["market", "oss", "docs", "so", "issue", "pr"];
const SOURCE_LABEL: Record<SourceKind, string> = {
  market: "Market & competitors",
  oss: "Open-source prior art",
  docs: "Technology documentation",
  so: "StackOverflow",
  issue: "Issues (prior art)",
  pr: "Pull / Merge Requests (prior art)",
};

function rank(s: SourceKind): number {
  const i = SOURCE_ORDER.indexOf(s);
  return i < 0 ? 99 : i;
}

/**
 * The stable name of a piece of evidence: where it came from, not where it
 * landed in the list. `location` is the sharpest available (it carries the line
 * anchor that distinguishes two excerpts of one page); `url` and `ref` are the
 * fallbacks for sources that have no anchor (StackOverflow answers, issues).
 */
export function contentKey(it: RawItem | EvidenceItem): string {
  return `${it.source}|${it.location || it.url || it.ref}`;
}

export function emptyLedger(): IdLedger {
  return { schemaVersion: ID_LEDGER_SCHEMA_VERSION, next: 1, assigned: {} };
}

/** The ledger the evidence on disk implies: numbering afresh would give an id the SRD cites to another page. */
function ledgerFromEvidence(dir: string): IdLedger {
  const ledger = emptyLedger();
  try {
    for (const e of JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8")) as EvidenceItem[]) {
      const n = Number(/^E(\d+)$/.exec(e?.id)?.[1]);
      if (!n) continue;
      ledger.assigned[contentKey(e)] ??= e.id;
      ledger.next = Math.max(ledger.next, n + 1);
    }
  } catch {
    // No readable dossier: nothing is numbered yet.
  }
  return ledger;
}

/**
 * Read the run's id ledger. A missing, unreadable or foreign-version one is
 * rebuilt from the dossier beside it rather than blocking the research run.
 */
export function loadLedger(dir: string): IdLedger {
  const p = join(dir, "ids.json");
  if (!existsSync(p)) return ledgerFromEvidence(dir);
  try {
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<IdLedger>;
    if (raw.schemaVersion !== ID_LEDGER_SCHEMA_VERSION) return ledgerFromEvidence(dir);
    const assigned = raw.assigned && typeof raw.assigned === "object" ? (raw.assigned as Record<string, string>) : {};
    const next = typeof raw.next === "number" && raw.next >= 1 ? raw.next : 1;
    return { schemaVersion: ID_LEDGER_SCHEMA_VERSION, next, assigned };
  } catch {
    return ledgerFromEvidence(dir);
  }
}

// Flatten all angle results into one list, order it canonically (source, then
// score) for reading, and name each item from the ledger so a citation written
// against a previous run still points at the same source. The ledger is mutated
// in place: new items take the next free ordinal, and an ordinal belonging to an
// item that has since disappeared is never handed to a different item.
export function assignIds(results: SourceResult[], ledger: IdLedger = emptyLedger()): EvidenceItem[] {
  const flat = results.flatMap((r) => r.items);
  flat.sort((a, b) => rank(a.source) - rank(b.source) || b.score - a.score || a.ref.localeCompare(b.ref));
  return flat.map((it) => {
    const key = contentKey(it);
    let id = ledger.assigned[key];
    if (!id) {
      id = `E${ledger.next++}`;
      ledger.assigned[key] = id;
    }
    return { id, ...it };
  });
}

/**
 * A digest of exactly which evidence this dossier holds. The SRD records the
 * fingerprint it was rendered against, so `check` can tell the user their
 * citations were written against a different dossier — the one failure the
 * stable ids cannot rule out (a source whose content changed under a stable
 * URL).
 */
// Deliberately NOT the engine's `fingerprint`, and renamed so the two cannot
// be confused: that one OBSERVES a URL (etag, last-modified, content hash) to
// answer "did this change". This one hashes a dossier's evidence set so `check`
// can tell the user their render is stale. Same word, unrelated questions.
export function evidenceFingerprint(evidence: EvidenceItem[]): string {
  const h = createHash("sha256");
  for (const e of [...evidence].sort((a, b) => a.id.localeCompare(b.id))) {
    h.update(`${e.id}\0${contentKey(e)}\0${e.snippet.length}\n`);
  }
  return h.digest("hex").slice(0, 16);
}

// Render the model-facing evidence document. Every item carries an id the SRD
// cites; the advisory grounding pass later reports which requirements rest on it.
export function renderEvidenceMarkdown(evidence: EvidenceItem[], meta: DossierMeta): string {
  const out: string[] = [];
  out.push(`# Evidence dossier`);
  out.push("");
  out.push(`**Idea:** ${meta.idea}`);
  if (meta.query) out.push(`**Query:** ${meta.query}`);
  out.push(`**Angles:** ${meta.angles.join(", ")} · **semantic:** ${meta.semantic ? "on" : "off"} · **built:** ${meta.builtAt}`);
  out.push("");
  out.push(
    `> Ground the SRD's requirements and decisions in this evidence. Cite items by id, e.g. \`[E1]\`. ` +
      `Grounding is advisory — \`construct check\` reports coverage but never fails on it. Still: prefer a cited claim to a guessed one.`,
  );
  out.push("");

  if (meta.unavailable?.length) {
    out.push(
      `> **Incomplete: ${meta.unavailable.length} source(s) could not be asked on this run.** What is missing below may exist; do not write "none found".`,
    );
    for (const u of meta.unavailable) out.push(`> - ${u}`);
    out.push("");
  }

  if (evidence.length === 0) {
    out.push(
      meta.unavailable?.length
        ? `_No evidence was retrieved because the sources above did not answer. Retry, or pin pages with \`construct research --url\`._`
        : `_No evidence was retrieved. Broaden the query, add angles, or check connectivity._`,
    );
  }

  for (const source of SOURCE_ORDER) {
    const items = evidence.filter((e) => e.source === source);
    if (items.length === 0) continue;
    out.push(`## ${SOURCE_LABEL[source]}`);
    out.push("");
    for (const it of items) {
      out.push(`### [${it.id}] ${it.title}`);
      const meta1 = [`ref: \`${it.ref}\``, it.location ? `loc: \`${it.location}\`` : "", `score: ${it.score}`].filter(Boolean).join(" · ");
      out.push(meta1);
      if (it.url) out.push(`url: ${it.url}`);
      out.push("");
      out.push("```");
      out.push(it.snippet);
      out.push("```");
      out.push("");
    }
  }

  if (meta.notes.length) {
    out.push(`## Retrieval notes`);
    out.push("");
    for (const n of meta.notes) out.push(`- ${n}`);
    out.push("");
  }

  if (meta.timings?.length) {
    out.push(`## Retrieval cost`);
    out.push("");
    out.push(`| Angle | Wall-clock | Requests | Cache hits | Bytes |`);
    out.push(`|---|---:|---:|---:|---:|`);
    for (const t of meta.timings) {
      out.push(`| ${t.angle} | ${(t.ms / 1000).toFixed(1)} s | ${t.requests} | ${t.cacheHits} | ${fmtBytes(t.bytes)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export interface DossierPaths {
  dir: string;
  evidenceJson: string;
  evidenceMd: string;
  metaJson: string;
  idsJson: string;
}

export function dossierPaths(dir: string): DossierPaths {
  return {
    dir,
    evidenceJson: join(dir, "evidence.json"),
    evidenceMd: join(dir, "EVIDENCE.md"),
    metaJson: join(dir, "meta.json"),
    idsJson: join(dir, "ids.json"),
  };
}

// Persist a run's evidence: evidence.json (machine-readable, what `check`
// reads), EVIDENCE.md (model-readable), meta.json, and ids.json (the id ledger
// that keeps `[E#]` meaning the same thing across re-runs). `dir` is the run's
// `evidence/` folder.
export function writeDossier(dir: string, evidence: EvidenceItem[], meta: DossierMeta, ledger: IdLedger = emptyLedger()): DossierPaths {
  mkdirSync(dir, { recursive: true });
  const paths = dossierPaths(dir);
  // The ledger goes first and every file is replaced whole: a run cut short must
  // not leave evidence whose ids the next run hands to something else.
  writeFileAtomic(paths.idsJson, JSON.stringify(ledger, null, 2));
  writeFileAtomic(paths.evidenceJson, JSON.stringify(evidence, null, 2));
  writeFileAtomic(paths.evidenceMd, renderEvidenceMarkdown(evidence, meta));
  writeFileAtomic(paths.metaJson, JSON.stringify(meta, null, 2));
  return paths;
}
