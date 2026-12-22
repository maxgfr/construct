# SRD authoring — turning the scaffold into a real SRD

`construct render` produces a *complete but generic* SRD scaffold: one functional
requirement per feature, templated acceptance criteria, the required NFRs, ADRs
from the candidate stack, a competitive table, a build plan and a traceability
matrix — with `[E#]` hooks auto-attached where evidence keyword-matched. Your job
is to raise it from "structurally complete" to "actually good."

## The conventions

- **`🧠 Decide:`** — an open decision (from `brief.openQuestions` or a field left
  blank). The **hard `check` fails** while any remain. Resolve each by making the
  decision: fold it into an ADR, a requirement, or scope — then remove it from
  the brief and re-render (or edit the rendered file and `SRD.json` together).
- **`[E#]`** — an inline citation to a dossier evidence item. Append it to any
  claim it grounds. Empty = ungrounded (the advisory coverage flags it).

## Where to spend effort

1. **Acceptance criteria.** Replace the generic Given/When/Then with concrete,
   *testable* behaviour, including failure paths. A criterion still carrying the
   renderer's template phrasing **warns at `light` and hard-fails at `complex`**
   — the level that certifies build-readiness cannot ship un-authored criteria.
   Follow `references/acceptance-criteria.md` — worked bad→good rewrites and the
   four-point checklist (observable outcome, bounded numbers, concrete actor,
   no restated requirement).
2. **Data model** (`architecture/DATA-MODEL.md`). The scaffold is *seeded by
   inference* from the feature titles — entity names with minimal `id`/`createdAt`
   attributes. **Verify, don't trust:** rename wrong entities, add the missing
   ones, give each its real attributes, and keep `FR.entities` in sync so the
   traceability matrix and the closure check stay meaningful.
3. **Interfaces** (`architecture/INTERFACES.md`). Also seeded by inference (one
   per detected external boundary + the primary UI surface). Verify each, define
   its actual contract, and keep `FR.interfaces` in sync.
4. **ADRs.** The scaffold gives a stack ADR (and, at `complex`, a data ADR).
   Ground them with `[E#]` from `docs`/`oss`/`so`, and add any other *material*
   decision (auth, hosting, sync model, build-vs-buy).
5. **NFRs.** Tighten the metric for each to something measurable and
   product-specific (per-category patterns and examples in
   `references/acceptance-criteria.md`). Ground the load-bearing ones.
6. **Competitive landscape.** Replace the generic notes with what the evidence
   actually says — the differentiator, the gap you're filling.

## Keep the model and the tree in sync

`SRD.json` is the source of truth the `check` reads for structure. **The
recommended enrich loop is to edit `SRD.json` directly, then run
`construct render --out <run> --from-srd`** — this re-emits the whole markdown
tree from the edited manifest WITHOUT rebuilding it from the brief, so the
human-facing `.md` and the gated manifest never drift. (Editing a rendered
`.md` by hand instead means mirroring the change back into `SRD.json` yourself,
or the next plain `render` overwrites it.) `--from-srd` normalises the JSON on
its first pass (parse→stringify), so a second run is a byte-identical no-op; it
honours `--merge` and `--prd` and preserves BUILD-PLAN progress. The structural
gate verifies references close: every `FR.entities/interfaces/nfrs` must name
something that exists.

**Modules mode.** When the brief declares `modules`, the full FR blocks live in
`prd/<module>/PRD.md` and `requirements/FUNCTIONAL.md` is only the cross-module
index — enrich acceptance criteria **in the module PRD and in `SRD.json`
together** (or, better, in the brief + re-render). The gate additionally
enforces the partition: every FR carries a `module` that resolves, every module
has its rendered PRD, and `dependsOn` closes over declared ids. A module with
zero FRs only warns. Prefer amending the brief and re-rendering over hand-
editing the PRD tree — module ids drive folder names and every render replaces
the generated `prd/` files.

## Levels

- `light` — lean: core NFRs, one ADR, one acceptance criterion per FR.
- `complex` — full NFR set, a second ADR, a failure-path criterion per FR, the
  full 5-way traceability matrix. Use it for anything you intend to build.

Choose `complex` whenever a build is even *possible* — it emits the failure
paths, the full NFR set and the traceability the build phase leans on. Reserve
`light` for a throwaway/exploration document. Switching levels later means a
re-render that **renumbers FR/NFR ids**: any tests already tagged with FR ids
must be retagged (`verify` flags the stale tags).
