# Working with subagents

Subagents save time and give fresh eyes. They change nothing else: alone, do the same work in sequence (`orchestrate --eco` writes a `RUNBOOK.md` for that), with the same gates.

**One writer.** Only you write in the run folder: `research`, `render`, `review`, `BUILD-PLAN.json`, `SRD.json`. Two writers at once lose evidence or progress. A subagent returns text; it may run the drills (`web`, `oss`, `tech`, `so`), which only print. A builder writes code, in its own git worktree.

`orchestrate --out <run> --phase <p>` writes the contracts in `<run>/orchestration/agents/<role>.md`, with absolute paths, the current work items and the rule on untrusted text. Give each subagent its contract and its items. `--list` shows which phases are ready. Run it again after the work items change. For Claude Code it also writes `<p>.workflow.mjs`, to launch with the Workflow tool. In a prompt you write yourself, copy safety rule 1 of SKILL.md word for word and put pasted evidence between delimiters.

## Pattern 1: research, one subagent per gap of `analyze`

It gets the product in one line, the gap and its drill command, uses its own web search too, and returns a few lines and the best URLs. Put all the URLs in one `research` call, **together with the angles and the pages already pinned**, then run `analyze` again. Start with the must-haves and the costly decisions.

## Pattern 2: adversarial review, one reader

One reviewer reads the whole SRD, because contradictions only show to someone who sees all of it. Give the run folder and adversarial-review.md, and nothing about your reasons. Not emitted by `orchestrate`.

## Pattern 3: three judges for one contested decision

For a decision that is hard to reverse and where the evidence conflicts or the user hesitates. `--phase adr-judges --adr <id>`. Three judges read the decision and the evidence it cites, each with one question: can this team build it in this time (feasibility); what does it cost to run, change and leave (operations and cost); does it serve these users (user value)? Each returns a score from 1 to 5 and a paragraph. With two scores of 3 or more, set `status` to `accepted` in `SRD.json` and write one line per judge in `alternatives`. Otherwise take the strongest objection to the user.

## Pattern 4: claim review, the pairs of `VERIFY.todo.json`

Each pair is a claim and an item it cites. Judge whether the item supports the claim, open its URL if the excerpt is not enough, and when in doubt take the harsher verdict:

```json
{ "claimId": "<as given>", "evidenceId": "<as given>", "verdict": "supported|partial|refuted|unsupported", "note": "<why, under 200 characters>" }
```

`partial`: it supports a weaker claim. `unsupported`: it does not bear on it. `refuted`: it says the opposite. Join the answers in one file, an array or `{ "pairs": [...] }`, and run `review --apply`.

- One `refuted`, or only `unsupported`, fails the claim: weaken it, cite something better, or remove the citation. `partial` passes, so reword the claim yourself.
- A pair without a valid verdict is reported and fails `check --semantic`.
- Verdicts are tied to the full text of the claim and of the evidence. After any edit, run `review` again and judge what changed. Never copy a fingerprint by hand.
- `--max-review <n>` keeps only the best-ranked pairs. The others are listed in `VERIFY.md` and are not judged, yet they do not fail the gate: tell the user.

## Pattern 5: build, the tasks that are ready

See build-playbook.md.
