# Brainstorm: ideas before the brief

For a user who cannot yet say what the product is, or who wants to compare directions. Skip it when they know.

1. Run `init --idea "<one line>" --out <run>`, then `brainstorm --out <run>`. It creates `brainstorm.json` and a readable `BRAINSTORM.md`; running it again refreshes the board and keeps the ideas.
2. Propose ideas with the user, a few per angle, and recommend a status for each. Angles: `reframe` (is the problem another one?), `segment` (whom else could it serve?), `feature`, `differentiator`, `anti-goal` (what it must not do), `wildcard`.
3. Write them in `brainstorm.json`:
   ```json
   {
     "ideas": [
       { "id": "B-001", "angle": "reframe", "title": "The problem is re-finding, not saving",
         "notes": "Every competitor solves saving well.", "status": "kept", "target": "goals" },
       { "id": "B-002", "angle": "differentiator", "title": "Import from Pocket in one click",
         "status": "kept", "target": "featureWishlist", "priority": "must" },
       { "id": "B-003", "angle": "wildcard", "title": "Shared team library", "status": "parked" }
     ]
   }
   ```
4. Run `brainstorm --out <run> --merge`, then finish the brief with interview-playbook.md. A merge can be repeated: an idea is folded once.

| Status | Effect of `--merge` |
|---|---|
| `proposed` | none; `check` warns while some remain |
| `kept` | goes to its `target`. Without a target it is skipped with a warning; set one and merge again |
| `parked` | becomes an open question, which **blocks `check`** until someone decides. Park only what must be decided |
| `rejected` | none |

Targets: `featureWishlist` (`priority` defaults to `could`), `competitors`, `goals`, `nonGoals`, `candidateTech`, `openQuestions`. An idea that contradicts an existing goal or non-goal is not merged: settle it in the brief first.
