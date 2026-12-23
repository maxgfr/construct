# What `verify` proves

| Command | Proves | Does not prove |
|---|---|---|
| `verify --out <run>` | the plan is valid, the declared files exist, a test names each built requirement (a warning if not) | that the test checks anything |
| `… --strict` | the same, and a built must-have that no test names fails | |
| `… --run-tests` | `testCommand` and the `verify.commands` of the done tasks exit 0, in the app folder | that no test is skipped or empty |
| `… --strict --acceptance --run-tests` | each criterion has its own command, which ran now and exited 0 | that the command tests that criterion: read it |

The app folder is `conventions.appDir`, or `--app <dir>`. `--run-tests` executes commands on the user's machine, without a sandbox: read the plan first (SKILL.md, safety rule 3).

## Binding criteria to tests

1. `verify --out <run> --acceptance --json` runs nothing and exits 1. `acceptanceResults` lists each criterion with its `frId`, `index` and `fingerprint`.
2. In the task that owns the criterion, which must be `done`, add one entry to `verify.criteria`:
   ```json
   {"frId":"FR-001","index":0,"fingerprint":"<from acceptanceResults>","command":"node tests/save-one-value.test.mjs","timeoutMs":5000}
   ```
   The command runs the test of that criterion, not the whole suite.
3. `verify --out <run> --strict --acceptance --run-tests --json`. Keep the output: it is the evidence, and no saved report is ever read back.

`passed`: the command ran now and exited 0. `failed`: it failed, ran out of time or printed more than 65,536 bytes on one stream. `not-tested`: no `--run-tests`, or a binding that is missing, double, stale or in a task not done; `reason` says which. Anything but `passed` fails the gate, for unfinished tasks too, so keep this gate for the end.

- The fingerprint covers the whole requirement. After any change to it, read the test again before you bind it; do not just copy the new value.
- `timeoutMs` goes from 1 to 600000, the default. A command must end by itself and must not leave a service running.
