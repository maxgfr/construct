# Writing the SRD

`SRD.json` is what `check` reads and what the documents come from. Edit it, then `render --out <run> --from-srd`. Repeat the options you use (`--prd`, `--merge` for a single `SRD.md`).

**After your first edit, never run `render` without `--from-srd`**: it rebuilds `SRD.json` from the brief and your text is lost. To add a feature later, add the requirement to `functional` and its id to a milestone in `buildPlan[].frIds` (without one it goes to the first), and note it in the brief. If a full render is really needed, keep a copy of `SRD.json` and bring your text back. `--level` and `--no-design` have no effect with `--from-srd`.

## What to write

| In `SRD.json` | The scaffold gives | You write |
|---|---|---|
| `functional[].acceptance[]` | generic `given` / `when` / `then` | testable criteria, at least one failure case per must-have (acceptance-criteria.md). A generic one left at `complex` fails `check` |
| `functional[].entities`, `.interfaces`, `.nfrs` | guesses | names and ids that exist elsewhere in the file; `check` fails on an unknown one |
| `nonFunctional[].metric` | default figures nobody asked for | a target from the brief or the evidence |
| `architecture.dataModel[]` | names guessed from the titles, with `id` and `createdAt` | the real entities and attributes |
| `architecture.interfaces[]` | one per external system guessed, plus the main screen | operations, data and failure modes |
| `architecture.adrs[]` | the stack, and hosting or data when the brief points to them | every decision that is costly to reverse, with a real alternative, what it costs, and `status` `proposed` or `accepted` |
| `product.metrics`, `scope.assumptions` | placeholders | the number that would prove success; the real constraints and unknowns |
| `competitive` | generic notes | what the evidence says, and the gap this product fills |
| `design` | see design-system-authoring.md | |
| `openQuestions` | copied from the brief | empty, once each decision is made and written in its place |

`light` has the core non-functional categories (performance, security, reliability) and one criterion per requirement. `complex` adds usability, observability and cost, a failure case per requirement and the design documents.

## Citations

- `[E4]` points to item 4 of `evidence/EVIDENCE.md`. In `SRD.json` put `"E4"` in `functional[].rationaleEvidence`, `nonFunctional[].rationaleEvidence`, `architecture.adrs[].evidence`, or the `evidence` of a competitor or project. An `[E4]` written in the text counts too and is reviewed.
- The scaffold attaches some by matching words. Read each one: remove it if the item does not support the claim.
- Cite what a reader would challenge: the stack, build or buy, the differentiator, the figures. The rest may stay uncited.
- `check` prints the share of requirements, targets and decisions with a citation, the evidence never used, and the dangling ids. A dangling id is a warning there and a failure with `--semantic`.

## Modules

For a product with separate parts, declare `modules` in the brief and give every feature a `module`, **before the first render**. Each module gets `prd/<id>/PRD.md` with its full requirements, and `requirements/FUNCTIONAL.md` becomes an index. The ids are folder names. `check` fails if a requirement has no module or a dependency does not exist.
