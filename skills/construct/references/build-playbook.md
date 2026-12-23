# From the SRD to the app

You write the code. `BUILD-PLAN.json` lists the tasks and `verify` compares the plan, the SRD and the app.

- Each render refreshes `id`, `title`, `milestone`, `frIds`, `acceptance` (pointers to criteria in `SRD.json`), `dependsOn` and `conventions.frTagPattern`. Do not edit them.
- Yours, kept across renders by feature title: `conventions.testCommand`, `conventions.appDir`, and in each task `status` (`todo`, `in-progress`, `done`), `artifacts`, `tests`, `verify.commands`, `verify.criteria`. Rewording a title resets its task.
- **Every test names its requirement**, as in `describe("FR-001 save an article")`. `verify` looks for that text in the test files.

## Steps

1. `T-000`: the project, its test command, CI. Set `appDir` (absolute, or relative to the run folder) and `testCommand`.
2. For each task whose dependencies are done (`status --out <run> --json` prints them as `frontier`, and the waiting ones as `blocked`): read its criteria in `SRD.json`, write the failing tests first, failure cases included, then the code. Record `artifacts` and `tests` as paths in the app, bind each criterion to its test (verify.md), set `done`, and run `verify --out <run>`. It only reads.
3. At the end of a milestone: `verify --out <run> --run-tests --strict` (safety rule 3: read the commands first). Then have the criteria compared with the tests by a reader who gets only those and the diff: which criterion does no test really exercise? Fix that before the next milestone.
4. At the end: `verify --out <run> --strict --acceptance --run-tests --json`, every criterion `passed`. Present the app against the success metrics of the SRD.

## Parallel build within a milestone

Tasks of one milestone do not depend on each other, but they can touch the same files: routes, database schema, shared exports, test or CI configuration. Do those one after the other. Give each other task to a subagent in its own git worktree, with its criteria and conventions. It returns the task id, worktree, artifacts, tests and test result, and writes nothing in the run folder. Merge one worktree at a time, record its task, run `verify`. Use `--strict` only when all are merged: it looks for tests of every built must-have. Check each command a builder proposes before you put it in the plan.

## When the SRD turns out to be wrong

Do not build something else silently. Change the requirement in `SRD.json`, `render --from-srd`, run `check`, and bind its criteria again: any change to a requirement makes its bindings stale. If identifiers moved, `verify` lists the tests that name an unknown one. If a task is blocked, set it back to `todo`, tell the user and take another.
