# CI, release and preview tools

The `ci` package holds the pull request gate, the proof pages, Cloud deploys, releases and previews.
Workflows under `.github/` only call its commands, and every command runs the same by hand:
`bun run ci --help` lists them and `bun run ci <command> --help` gives each one's flags. Releases
are described in [RELEASING.md](../RELEASING.md).

## The gate

A pull request has one required result: the `gate` check. For the pushed commit it runs:

- **checks**: every step of `bun run check`, from the one list in `ci/src/contracts/checks.ts`;
- **tests**: `bun run test`, and `bun run test:hosted` for the hosted tests;
- **apps 2 tests**: `bun run apps-next:test`, on a machine of their own, when `packages/apps-next` or code its tests
  load changed (`appsNextTestPaths` in `src/contracts/gate-paths.ts`);
- **journeys**: the journeys the change reaches, on the change (the **head**), in a pinned browser
  image. A failing journey fails the gate.

**The plan.** `bun run ci gate-plan --base-ref <branch>` prints what the gate would run for your
commits and why each journey was chosen. A journey is planned when its own files, its feature's map
file or the code its product runs changed, when the surface snapshots name an entrypoint its
feature claims, or when the journey harness changed (the paths are `journeyHarnessPaths` in
`ci/src/contracts/gate-paths.ts`). On the default branch every journey runs. A checkpoint is
expected to change exactly when its recording changed in the same commit; a journey asserts every
checkpoint against its committed recording, so one that changes without its recording fails the
gate.

**What a journey machine uploads.** A machine on which every journey passed uploads what the proof reads
(screenshots, recordings, transcripts, the report) and its logs, kept one day: the proof store keeps its
own copy for 30. Its traces go along for journeys whose recordings the change moved, and for every
journey when a change plans 40 or fewer (`everyTraceUpToJourneys` in
`ci/src/implementation/gate/passed-evidence.ts`); the proof page says which were left out and how to
record one. A machine that did not pass, a cancelled one included, uploads its whole folder, kept seven
days.

**Reuse.** The gate keeps each step's result under a key made from the step's command, the machine's
platform and the step's inputs, and reuses it when a later run has the same key
(`ci/src/implementation/gate/inputs.ts`). For most checks the inputs are the whole commit tree, so
any change runs them again; steps with narrower inputs are listed in
`ci/src/implementation/gate/steps.ts`. The key covers a result, not the files a step left: a step that passed
runs again when a step that needs it runs. Never re-run a failed gate to get a pass: the same inputs
give the same result. Only when every failed test ran into its time limit is nothing decided: that step
runs again on a rerun, and the gate's log names it with both answers if it then passes.

## Adding a step to `bun run check`

1. Add it to `checkSteps` in `ci/src/contracts/checks.ts`: an id, a name and the command. Both
   `bun run check` and the gate run that list, all steps at once, so a step must run with no network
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

- deploy events sent to the log service for each production deploy;
- an issue describing the state of `main` (the scoreboard, `bun run ci scoreboard`, shows the state
  but opens no issue);
- tests against the deployed Cloud: hosted tests and journeys run Cloud locally with stand-ins;
- a Cloud test stage per pull request, and the scheduled removal of such stages (private previews
  of a checkout are `bun run ci preview`);
- the workflow that builds the patched Bun runtime (`scripts/releases/bun-runtime/README.md`).
- admission: running each new or changed test file and journey many times under perturbed
  conditions (CPU starvation, worker counts, time zones) before the gate passed it;
- journeys on the base commit: the gate runs journeys on the change only, so a proof's screenshot
  pairs have no before, and `bun run journeys` always asserts the committed recordings.

## After a push

`bun run ci verdict --sha $(git rev-parse HEAD) --pr <number> --max 1700` waits for the gate's verdict
on that commit and prints it with what to do next, and the address of its proof page; its exit codes are in
`bun run ci verdict --help`. `bun run ci proof show --pr <number>` reads the same proof in a
terminal. The page is built by
`ci/src/implementation/proof-build.ts` and drawn by `ci/src/implementation/proof-viewer.ts`.

A change to the code that produces proof can only get an inconclusive verdict: the changed code
produced the proof. That code is `proofCodePaths` in `ci/src/contracts/gate-paths.ts`. It includes
`ci/`, `lab/` and all of `journeys/` except the recordings, so a change that adds or edits a journey
declaration or body is inconclusive too.

### Who reviews it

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
