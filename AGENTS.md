# Working on Executor

Read [CONTEXT.md](CONTEXT.md) for product vocabulary and [coding style](notes/coding-style.md) before changing code.

## Architecture & product boundaries

- **Effect v4 internally, ordinary values and Promises at public SDK / `apps` author boundaries.** Compose Effects directly inside the library; convert at the external boundary and derive author callback types from native contracts.
- **Product-owned authorization.** Core SDK ownership is a lookup primitive, not permission enforcement. Share capabilities and UI views by passing product-specific slots from the host; keep local and hosted product models distinct.
- **Zero-downtime online migrations.** Cloud migrations run before replacement servers deploy (`src/migrate.ts` under a Postgres advisory lock) and failed deploys do not roll back SQL. Add schema first, deploy code using it, drop obsolete fields in a later release; shipped migration/data steps are immutable and idempotent; never reset data, relabel a schema version, or run migrations inside HTTP requests. Verify against `packages/sdk/test/storage-versions.test.ts`.

## Verification & testing

- **Every user-visible product change is proven from what a person or agent sees.** For user-visible product behavior changes, update the feature map (`journeys/src/features/` + `bun run features`), then prove the behavior with a journey (`journeys/test/`) or a surface/invariant test (`x.verifies.ts` + `x.test.ts` + `breaks/*.{patch,json}`, regenerated via `bun run tests` and proved via `bun run tests:break <id>`), or block it with a seam reason (`journeys/src/journeys/blocked.ts`). Internal utilities or unwired shared UI primitives do not need feature-map or `blocked.ts` entries.
- **Never bend a test or journey to pass, and never re-run a failed test or CI job to get a pass.** Replay the printed `LAB_SEED` locally; if the map and product disagree, block and report it.
- **Which check, and when.** While editing, run only the tests you are working on: `bun run test <file>` (about a minute). When the change is finished, run `bun run format`, then `bun run check` (usually 2 to 5 minutes). It already covers types, lint, formatting and generated files, so don't run those separately as well. If a step fails, fix the cause, rerun that step with the command it prints, then run `bun run check` once more: all of it has to pass.
- **Builds and type checks reuse finished results.** `apps:build`, `framework:build` and `typecheck` compare every file a finished result read, by content, also with results from other checkouts on the machine, and run only what a change can reach. Run them whenever you want; `--fresh` runs all of it.
- **Never put a time limit on a check.** Start `bun run check` or a suite as a background command without `timeout`, do other work or end your turn, and let its exit wake you. Don't `sleep` or poll. A check that was cut off proves nothing and has to start over. `[heavy-queue] QUEUED` means it is waiting for its turn on a shared host, up to 20 minutes, not that it hangs.

## Before merging

GitHub runs no tests. Whoever makes a change proves it:

1. Test the committed change on top of the newest `main`, and again after the last edit. Write in the pull request what ran, the result and what didn't run. "Couldn't run" isn't passed, and a failure counts as already there only if it also fails on `main`.
2. A change that touches saved data also runs the tests that upgrade old data: `bun run test packages/sdk/test/storage-versions.test.ts`, and after `bun run journeys:build` also `bun run journeys journeys/test/older-data.journey.ts`. Two runs of the same self-host case on one machine collide.
3. If `main` is broken, only the fix merges.
4. Pick the few journeys that prove the change, not all of them. The pull request names them, or says why none does, and the run that counts for the merge uses those. A change that touches saved data always names the `older-data` journeys.

- **Commands:** `bun run check`, `bun run test <files>`, and after `bun run journeys:build` (`journeys:build:desktop` for desktop journeys) `bun run journeys <files>`. Before every merge also `node scripts/releases/release-notes.ts --check origin/main --title "<pull request title>"`.
- **What a change reaches:** `bun run ci gate-plan --base-ref origin/main` lists it and runs nothing. It can select every journey, so it is a list to choose from, not an order to run all of it.
- **Where:** heavy runs go through the job queue on our own machines. `bun run remote` rents a machine and is not the default.
- **Journeys that start containers,** such as the self-host ones, can end with `the host's network changed` when another container on that machine starts or stops. That run has no result, neither passed nor failed. In a network of their own, on `agent-host-la2`, they run with `~/agent-workspace/agent-instructions/host-load/trials/executor-suite/run -- bash -c "bun run journeys:build && bun run journeys <files>"`.
- **The author** runs the plain commands above: `bun run check`, and the tests and journeys the change can affect. What ran, the result and what didn't run go into the pull request, or into the author's report if somebody else opens it.
- **The run that counts for the merge** is made on `agent-host-la`, on exactly what `main` becomes. Before a merge, all unit tests run once for each group of changes, on exactly what `main` becomes. The merge thread does it there before each merge, with `bun ~/agent-workspace/dx-watch/scripts/own-run.ts <full commit>...`. It tests a commit as it is if it contains `main` or `main` contains it, and otherwise joined on `main`, in the order given. Up to 40 reached journeys all run, and `--journeys ID,ID` only adds to them. Above 40 it asks for a choice, `--journeys ID,ID` or `--no-journeys "WHY"`, and records it with how many the plan reached. `--full` runs every suite and every journey. Exit 0: passed, 1: a part failed, 2: no verdict, run it again. The result is a file under `~/.local/state/executor-merge-groups/runs/<tree>/` there. A failed run stays on record for its tree unless the same tests fail on `main` too.
- **Any agent on `agent-host-la`** may make that run earlier, for example whoever opens the pull request. The merge thread uses the result and runs nothing again if neither `main` nor the change has moved since and the run covered every journey that the pull request names.
- **Installing needs network:** `bun install` and `bun install --cwd packages/apps-next --frozen-lockfile`. Without the second, the type check, the apps 2 tests and some unit tests fail. Desktop journeys also need the system packages that `node ci/scripts/desktop-machine.ts missing` names, and once per checkout `node apps/local/desktop/node_modules/electron/install.js` and `node apps/local/desktop/scripts/sandbox.ts`, which uses `sudo`.
- **The independent review stays.**
- **One full run before each beta,** started by the release watcher. It uses `--full` or names every suite, because on an unchanged `main` the plan finds nothing to run: `bun run check`, `bun run test`, `bun run test:hosted`, `bun run apps-next:test`, `bun run journeys:build:desktop`, then `bun run journeys` without files.
- **January 3, 2027:** while `agent-host-la2` can't be reached, nothing merges except fixes for incidents.

## Workflow & releases

- **Workspace:** keep `~/agent-workspace/executor-next` clean on `main`; do work in a rift workspace on a named branch and run `bun install` + `bun run workspace:check --task`.
- **Before pushing:** `bun run format`, `bun run check` and the targeted `bun run test <path>` have passed on the finished change.
- **Public `v2` mirror:** `UsefulSoftwareCo/executor` `v2` is exported from `main`. Never push or open PRs directly against `v2`; port external `v2` PRs with `Public-PR: UsefulSoftwareCo/executor#<number> <full head sha>`.
- **Release notes:** add `Release-note: Feature|Improvement|Fix: <plain sentence>` in commit bodies for user-visible changes (`node scripts/releases/release-notes.ts --check origin/main`).
- **`apps` versions & protocols:** changes to `packages/apps` require bumping `packages/apps/package.json`, `bun install`, and `bun run apps:record`. Never edit `node_modules` or `packages/apps/protocols/*.json` directly (`bun patch`, `bun run apps:protocols --write`).
- **Cloud Worker budgets:** never raise budgets to fit a change; record justified growth with `bun run hosted:cloud:worker-sizes --record <worker> "<reason>"`.
