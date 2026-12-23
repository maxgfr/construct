# What `check` requires

**Errors (exit 1)**
- a required file is missing, or `SRD.json` cannot be read;
- a `🧠 Decide:` callout or an entry in `openQuestions` remains;
- no functional requirement, two with the same title, or one without criteria or with an empty `given`, `when` or `then`;
- a requirement names an entity, an interface or a non-functional requirement that does not exist;
- a non-functional category is missing: performance, security, reliability; at `complex` also usability, observability, cost;
- a decision lacks its context, decision or consequences, or its status is not `proposed` or `accepted`;
- modules or design documents are incomplete, when there are some;
- **at `complex`, text of the renderer remains** in a criterion, an interface contract, the alternatives of the stack decision, the success metric or the assumptions. At `light` this is a warning.

**Warnings**
- a vague word in a `then`: a guess about your prose, so it can be wrong;
- default figures in the targets, default design tokens;
- `TODO`, `TBD` or `FIXME` in a document, ideas not yet decided, a citation that points nowhere, no evidence.

Messages name the quality that is missing, from ISO/IEC/IEEE 29148:2018 §5.2.4: unambiguous, verifiable, complete, traceable, feasible. Rewrite the sentence so that it says something; do not write around the pattern. Three qualities need a reader: one need per requirement, no contradiction, and achievable with the means of the brief. That is the review of adversarial-review.md.

So a green `check` at `complex` means that nothing is missing and nothing is left from the scaffold. It does not mean that the requirements are good.
