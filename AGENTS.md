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
- **Builds and type checks reuse finished results.** `apps:build`, `framework:build` and `typecheck` compare every file a finished result read, by content, also with results from other checkouts on the machine, and run only what a change can reach. Run them whenever you want; `--fresh` runs all of it. CI always runs all of it.
- **Leave full suites to the gate.** On every push to a pull request it runs all of `bun run test` and `bun run test:hosted`, and the journeys the change reaches, in about 8 to 10 minutes. If you need a full suite or a journey before that, use `bun run remote -- <command>` on shared hosts. Cloud journeys need `--size xlarge`.
- **Never put a time limit on a check.** Start `bun run check`, a suite or the `ci verdict` command below as a background command without `timeout`, do other work or end your turn, and let its exit wake you. Don't `sleep` or poll. A check that was cut off proves nothing and has to start over. `[heavy-queue] QUEUED` means it is waiting for its turn on a shared host, up to 20 minutes, not that it hangs.

## Workflow & releases

- **Workspace:** keep `~/agent-workspace/executor-next` clean on `main`; do work in a rift workspace on a named branch and run `bun install` + `bun run workspace:check --task`.
- **Before pushing:** `bun run format`, `bun run check` and the targeted `bun run test <path>` have passed on the finished change.
- **After pushing:** wait in the background with `bun run ci verdict --sha $(git rev-parse HEAD) --pr <N> --max 1700` (never poll; without `--max` it gives up after 9 minutes, sooner than some gate runs end), then verify `bun run ci proof show --pr <N>` before handover. See `bun run ci --help`.
- **Public `v2` mirror:** `UsefulSoftwareCo/executor` `v2` is exported from `main`. Never push or open PRs directly against `v2`; port external `v2` PRs with `Public-PR: UsefulSoftwareCo/executor#<number> <full head sha>`.
- **Release notes:** add `Release-note: Feature|Improvement|Fix: <plain sentence>` in commit bodies for user-visible changes (`node scripts/releases/release-notes.ts --check origin/main`).
- **`apps` versions & protocols:** changes to `packages/apps` require bumping `packages/apps/package.json`, `bun install`, and `bun run apps:record`. Never edit `node_modules` or `packages/apps/protocols/*.json` directly (`bun patch`, `bun run apps:protocols --write`).
- **Cloud Worker budgets:** never raise budgets to fit a change; record justified growth with `bun run hosted:cloud:worker-sizes --record <worker> "<reason>"`.
