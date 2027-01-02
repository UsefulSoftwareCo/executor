# CI, release and preview tools

The `ci` package holds the plan of what a change needs to run, Cloud deploys, releases and previews.
Workflows under `.github/` only call its commands, and every command runs the same by hand:
`bun run ci --help` lists them and `bun run ci <command> --help` gives each one's flags. Releases
are described in [RELEASING.md](../RELEASING.md).

## Before a change merges

GitHub runs no checks, tests or journeys. Whoever makes a change runs them before it merges:
"Before merging" in [AGENTS.md](../AGENTS.md) says what and with which commands.

**The plan.** `bun run ci gate-plan --base-ref <branch>` prints which journeys your commits reach and why
each was chosen, and whether they need the hosted tests and the apps 2 tests (`appsNextTestPaths` in
`src/contracts/gate-paths.ts`). A journey is planned when its own files, its feature's map
file or the code its product runs changed, when the surface snapshots name an entrypoint its
feature claims, or when what every journey uses changed: the journey harness (`journeyHarnessPaths`
in `ci/src/contracts/gate-paths.ts`), the support files in `journeys/test/support/`, what prepares
a machine for journeys or runs them (`journeyMachinePaths`) and what the products load from outside
the workspaces they are built from (`productPathsOutsideWorkspaces`). A test follows the relative
imports of the products, the lab and the journeys, and fails when one of those files would plan no
journey. A file that is only read by its path has to be added to those lists by hand. A checkpoint is
expected to change exactly when its recording changed in the same commit; a journey asserts every
checkpoint against its committed recording, so one that changes without its recording fails.

**Known gap in the planner: development dependencies.** Changes to non-test files in `policy/`,
`journeys/README.md`, `journeys/breaks/`, `journeys/src/features/`, `journeys/src/journeys/` or
`journeys/src/generated/behaviors.ts` plan every journey without a rule asking for a full run.
`workspaces.ts` follows the development dependency on `@executor-js/test-policy` in
`packages/app-atproto/package.json`, so `planJourneys` counts `policy`, `journeys` and
`apps/hosted/server` as code Local runs. Other packages also lead to `lab`.
`generated-data-is-not-harness` in `ci/test/gate-plan.test.ts` says the feature map and behavior list
plan no journeys, but passes an empty list of product directories. On January 2, 2027 (UTC), excluding
`journeys/README.md`, `policy/coverage.md` and `policy/src/invariants.ts` changed only 12 of the last
100 plans touching those files (two fell from 450 to zero, ten from 450 to 270). We left the rules
unchanged. Before changing which dependencies count, show what reads each affected file and compare
plans for recent changes before and after.

**Reuse.** `bun run ci gate run --group <group> --known <directory>` keeps each step's result under a key
made from the step's command, the machine's platform and the step's inputs, and reuses it when a later run
has the same key (`ci/src/implementation/gate/inputs.ts`). For most checks the inputs are the whole commit
tree, so any change runs them again; steps with narrower inputs are listed in
`ci/src/implementation/gate/steps.ts`. Never run a failed step again to get a pass: the same inputs
give the same result.

## Adding a step to `bun run check`

1. Add it to `checkSteps` in `ci/src/contracts/checks.ts`: an id, a name and the command. Both
   `bun run check` runs that list, all steps at once, so a step must run with no network
   beyond loopback.
2. Show it failing: a test of kind `check` in `ci/test/check-steps.test.ts`, declared in
   `ci/test/check-steps.verifies.ts`, that runs the step on a small violating input and asserts it
   names the violation, with a break in `ci/test/breaks/` that disables the check. If the step has
   no small violating input, list it with the reason in `policy/src/checks.ts`.
3. Run `bun run tests` and commit what it regenerates.

## Deploys, and what is not there

`.github/workflows/cloud-deploy.yml` deploys Cloud with `bun run ci cloud`: on pushes to `main`
and to any stage when started by hand.
These no longer exist, and nothing replaces them:

- checks, tests and journeys on GitHub, with a required `gate` result and a proof page per pull request;
- deploy events sent to the log service for each production deploy;
- an issue describing the state of `main` (the scoreboard, `bun run ci scoreboard`, shows the state
  but opens no issue);
- tests against the deployed Cloud: hosted tests and journeys run Cloud locally with stand-ins;
- a Cloud test stage per pull request, and the scheduled removal of such stages (private previews
  of a checkout are `bun run ci preview`);
- the workflow that builds the patched Bun runtime (`scripts/releases/bun-runtime/README.md`).
- admission: running each new or changed test file and journey many times under perturbed
  conditions (CPU starvation, worker counts, time zones);
- journeys on the base commit: `bun run journeys` always asserts the committed recordings.

## Who reviews it

Changes to `ci/`, `lab/`, `.github/` and `journeys/` need the independent review described in the
workspace's full-send Review section. That review counts as the owner's review. Ask the owner first
only for a one-way door or a major product change, as the workspace's `AGENTS.md` defines them. The
same holds for the other files in `proofCodePaths`; the recordings are not part of it.

In this code, always ask the owner before merging a change that:

- publishes a package or a release, or changes how one is published;
- exposes a secret, or lets more code, jobs or people reach one;
- runs against production data.

The reviewer looks specifically at every change that skips, weakens or removes a test or a required
check, and says in the review what stops being caught.
