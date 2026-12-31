# Journeys

A **journey** proves one or more behaviors of the [feature map](src/features/README.md) by doing
what a person or an agent does, through a public surface of a running product, and comparing what
it shows with a recording. Journeys run the built product as separate processes; the in-process
tests in each package's `test/` run it inside the test (see [policy](../policy/README.md)).

## Where things are

| What                                             | Where                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------ |
| The contract a journey declaration satisfies     | `journeys/src/contracts/journey.ts`                                            |
| Declarations, one file per feature or group      | `journeys/src/journeys/`, every one listed in `journeys/src/journeys/index.ts` |
| Bodies, one test file per declaration file       | `journeys/test/<file>.journey.ts`                                              |
| Shared steps for bodies                          | `journeys/test/support/`, `journeys/src/implementation/fixtures.ts`            |
| Recordings (accessibility trees and transcripts) | `journeys/test/__journeys__/<journey id>/`                                     |
| Breaks                                           | `journeys/breaks/<journey id>.patch` and `.json`                               |
| The blocked list                                 | `journeys/src/journeys/blocked.ts` and the files it spreads                    |
| The harness (`journey(declaration, body)`)       | `journeys/src/implementation/harness.ts`                                       |
| What is covered, per surface (generated)         | `surface/journeys.md`                                                          |

## A journey is a declaration and a body

The **declaration** is typed data the checks and the gate's planner read without running
anything. The shortest is in `journeys/src/journeys/rotate-api-key.ts`; one with checkpoints is
in `journeys/src/journeys/rename-app.ts`. Its fields:

- `id`: `<file>.<name>`, lowercase kebab case. The part before the dot is the name of the test
  file that holds the body.
- `feature` and `proves`: the feature and the behaviors, written `area.feature/behavior`. They are
  typed by `BehaviorId`, generated from the feature map into `journeys/src/generated/behaviors.ts`,
  so a behavior that does not exist is a compile error. Every behavior must exist on the journey's
  surface in the map.
- `surface`: where the behavior is seen. `local-web`, `cloud-web` and `self-host-web` are the three
  dashboards in a browser; `local-api`, `cloud-api` and `self-host-api` are the HTTP APIs called
  with a key or token; `cli` is the `executor` command; `mcp` is an agent connected over MCP.
- `instance`: what the harness starts. `local` is a Local server; `service` is Local as the
  background service the CLI manages; `cloud` and `self-host` are the hosted products (below);
  `none` starts nothing.
- `checkpoints`: browser journeys only (below).
- Options that ask the harness for more: `browser` (a CLI or API journey that also shows its effect
  in a dashboard), `person` (hosted only: `"none"` starts with nobody signed in), `agent` (how an MCP
  agent answers approvals: `"browser"` or `"native"`), `personIn` (a person in the dashboard beside
  an MCP agent), `client: "oauth"` (an MCP client that signs in with
  OAuth), `catalog`, `provider`, `providerTokens` and `npmRegistry` (stand-ins, see
  [lab](../lab/README.md#stand-ins)), `olderData` (a Local or self-host instance that starts on the
  data folder of a published older version, see [older data](../lab/older-data/README.md)), `limits` (lower execute limits on Local) and `leavesOut`
  (below). `journeys/src/implementation/journey-check.ts` says which combinations are allowed.

The **body** is `journey(declaration, (context) => Effect)` in `journeys/test/<file>.journey.ts`.
The context holds only what the declaration asked for: `local` or `hosted`, `cli`, `web`, `mcp`,
`api`, and the stand-ins. Set up through the API or the CLI where that is quicker; do the behavior
itself the way a person or agent does it. `journeys/test/rename-app.journey.ts` is a browser body;
`journeys/test/rotate-api-key.journey.ts` is a CLI body.

Register a new declaration file in `journeys/src/journeys/index.ts`, then run `bun run features`.

## What a journey compares

- **Checkpoints (browser journeys).** Each checkpoint names one behavior and a caption. At
  `web.checkpoint(id)` the harness waits until the page is settled, reads its accessibility tree,
  normalises it (ids, times and paths become placeholders) and compares it with
  `journeys/test/__journeys__/<id>/<checkpoint>.aria.yml`. It also takes a screenshot for the proof
  page, which is never compared. Every behavior a browser journey proves needs a checkpoint, the
  checkpoints must be reached in the declared order, and an `expect` on the returned tree may add
  what the recording alone does not make plain.
- **Transcripts (CLI, MCP and API journeys).** Every command, call or request and its answer is
  written, normalised, to a transcript, and the whole transcript is compared with
  `journeys/test/__journeys__/<id>/transcript.txt`. These journeys have no checkpoints unless they
  name a `browser`. The shortest recorded transcript is
  `journeys/test/__journeys__/open-dashboard.pair-without-server/transcript.txt`.
- **Listings the product orders at random.** Declare them, never sort them yourself. A checkpoint
  takes `unordered: { items, because }` from `journeys/src/contracts/listings.ts`;
  `bun run features` fails when a recorded tree shows such a listing without it. The CLI and API
  drivers take `unorderedBy` and `unsettled` (a field the product fills in later) and write a line
  into the transcript saying so.
- **Left out.** On Cloud and self-host a new organization's managed Executor app and account arrive
  in the background. An API journey that must ignore them declares `leavesOut` (items in
  `journeys/src/contracts/left-out.ts`) and passes `leftOut` to the request; the harness refuses a
  `leftOut` the declaration did not declare.

## Settled, and what to do when a page gives no signal

A dashboard page is **settled** when `<html>` carries `data-hydrated` and `data-settling="0"`, and
React holds no streamed HTML in a hidden part of the document (`settledSelector` in
`lab/src/contracts/journey.ts`). React reveals that HTML up to 300 ms late, or drops it when the
page drew that part first; until then a locator can find a second, hidden copy. The dashboards count
work in flight with the marks in `packages/ui/src/implementation/hooks/settle.ts`, released only
after React has committed what the work changed:

- **A query**, every time it waits: before its first answer and while it refetches a value it
  already has (on mount, on focus, by a poll). Every query definition passes through `settles`,
  whether it is built from an HTTP API client or from a plain browser fetch.
- **A mutation**, from its call until its promise and whatever it does next have finished:
  `useSettled(useAtomSet(atom, { mode: "promiseExit" }))`; one used as a value is counted with
  `useSettling(result.waiting)`.
- **A navigation**, from the router's `onBeforeNavigate` until `onRendered` (`RouteSettles` in
  `packages/dashboard-start/src/implementation/shell.tsx`).
- **A loading placeholder** or other work a page declares, with `useSettling(active)`, marked
  before the browser paints.

Between those, a page is settled: a page fed by a live stream is settled between pushes. An
action whose effect reaches the page only by a later push is not covered by any mark; that is
the product's to fix (rule 2 below).

Write each step as: act, wait for the landmark the action leads to (a heading, a dialog closing, a
status) with a Playwright locator inside `web.act`, then checkpoint. The landmark wait closes the
moment where the old page still reads as settled; the checkpoint's settle wait closes the moment
where the first matching state is not the last.

When a checkpoint's tree differs between runs because the page read as settled while it was still
changing:

1. If the page is loading something and does not say so, add a settle signal in the product: a
   query passes through `settles` where it is defined, a mutation through `useSettled`, and other
   work is counted with `useSettling(active)` in the component. It must change nothing a person
   sees.
2. If the product shows a wrong or temporary state as final, that is a product defect: block the
   behavior on that surface (below) and report it. Never wait for text the product should have
   signalled, and never add a step that works around it.

## Rules, and what enforces each

| Rule                                                                                        | Enforced by                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A journey is never retried, skipped or focused                                              | `retry: 0` and `allowOnly: false` in `vitest.journeys.config.ts`; `scripts/journeys.ts` refuses retry, timeout, pool and focus flags; the lab reporter fails skipped and retried runs; lint `executor/no-test-timeout-or-retry`, `executor/no-skipped-or-focused-tests`  |
| No timed waits and no polling                                                               | lint `executor/no-test-waiting` (timers, sleeps, `waitForTimeout`, `networkidle`, wait loops); the test-code timer tripwire in `lab/src/implementation/tripwires.ts`. Time limits in the drivers only detect hangs                                                       |
| No pixels                                                                                   | lint `executor/no-pixel-assertions`; lint `executor/journey-through-harness` refuses raw screenshots, so pixels come only from a checkpoint and are never compared                                                                                                       |
| Any order, beside any other journey                                                         | files and journeys shuffled every run with a printed seed (`vitest.journeys.config.ts`); each journey gets its own instance, data directory, port, browser and CLI home from the harness, and `executor/journey-through-harness` refuses starting any of these in a body |
| No network beyond loopback                                                                  | `bun run journeys` runs in a loopback-only network namespace (`scripts/no-network.ts`); the browser fails a journey on any request outside loopback and the stand-ins it was given                                                                                       |
| Declarations agree with the map, recordings declare random order, every journey has a break | `bun run features:check` (`journeys/scripts/features.ts`)                                                                                                                                                                                                                |

## Breaks

A **break** is a change to product code under which the journey fails where it says it will. It
proves the journey tests what it claims. `journeys/breaks/<id>.patch` changes only files under
`apps/` or `packages/` (never a test), and `journeys/breaks/<id>.json` says where it fails and why:
`{ "fails": "<checkpoint id or transcript>", "why": "<one sentence>" }`.
`journeys/breaks/rename-app.rename.json` is an example.

- Commit the product change first, make the smallest breaking edit, save `git diff` as
  `journeys/breaks/<id>.patch`, then restore the edit.
- Prove it: `bun run journeys:breaks <id>` copies `HEAD` with your uncommitted product changes to a
  scratch directory, applies the patch there, builds what it touches and runs the journey. It passes
  only when the journey fails at the named place by a tree or assertion difference, never by a
  timeout or a failed step.
- `bun run features:check` fails when a journey has no break or its patch no longer applies.

A break the journey passes means the journey does not prove the behavior: the recording or the
assertions miss what the behavior is about. Fix the journey; never weaken the break.

## The blocked list

A behavior on a surface is **blocked** when it cannot be proven yet: the harness lacks a piece,
the product has a defect, or the map and the product disagree. Blocked entries are
`{ behavior, surface, seam }` in the files `journeys/src/journeys/blocked.ts` spreads;
`journeys/src/journeys/blocked-hosted.ts` is a short one. The seam says exactly what is missing or
wrong, as a person would check it: the steps, what the product shows, what the map says, and what
would unblock it. Start it with `product defect:` or `map and product disagree:` when it is one.
A behavior is never both blocked and proven; `bun run features:check` fails if it is.

## Cloud and self-host journeys

Declare `instance: "cloud"` or `"self-host"` and the matching surface. `bun run journeys` reads the
selected journeys' instances and starts only the products they need
(`journeys/src/implementation/hosted-setup.ts`); a run of Local journeys starts neither.

- **People and organizations.** Self-host gives each journey its own instance and container, set up
  by first-run setup. Cloud is one instance per run, with a new person and organization for each
  journey; their names are masked in recordings. The body gets them as `hosted`
  (`HostedPerson` in `journeys/src/implementation/harness.ts`); `person: "none"` starts with nobody
  signed in. A second person joins through an invitation: `hosted.invite(role)` then
  `hosted.invitee(invitation, { join })`, as `journeys/test/join-organization.journey.ts` does.
- **One body for both products.** `onBoth` in `journeys/src/journeys/hosted-pair.ts` makes two
  declarations, `<prefix>.<name>-self-host` and `<prefix>.<name>-cloud`; loop over both with one
  body, as `journeys/test/switch-organization.journey.ts` does. Branch on `hosted.product` only for
  a fixed difference between the products, never on page state. HTTP API journeys use `onHosts` in
  `journeys/src/journeys/api-hosts.ts` for all three products.
- **Opt-in pieces.** Self-host fetches the `apps` framework from an npm registry when it builds an
  app; a journey that builds one declares `npmRegistry: "stand-in"` (with `onBoth`,
  `selfHostBuildsApps: true`). OAuth and webhook providers are `provider`. Nothing is started that
  a journey did not ask for.
- **Cloud CLI sign-ins live in one file.** The CLI keeps sign-ins in the machine's keyring, keyed
  only by host, and every Cloud journey in a run shares one host. So every Cloud journey that runs
  `executor login` belongs in `journeys/test/cli-sign-in.journey.ts`, whose journeys run one after
  another; the harness fails a second file that tries. Self-host is exempt, since each journey has
  its own host.
- **Start Cloud journeys on a dashboard page**: Cloud's front page is the marketing site, which has
  no settle marks.
- Before the first hosted run on a machine: `bun run images:pull`.

## Running journeys

```sh
bun run journeys:build
bun run journeys journeys/test/rename-app.journey.ts
bun run journeys journeys/test/rename-app.journey.ts --journey rename-app.rename
bun run journeys journeys/test/rename-app.journey.ts --update
```

- `journeys:build` builds what the journeys run (rerun it after product changes). Desktop journeys
  need `journeys:build:desktop`, which also builds the desktop app.
- Pass files to run; never filter with `-t`, which counts the rest as skipped and fails the run. Use
  `--journey <id>[,<id>]` to run some journeys of a file.
- `--update` records new or changed trees and transcripts. Review every changed recording before
  committing it: it is what the gate compares against. Without `--update` a missing recording fails.
- Evidence (result, trees, screenshots, video, trace, transcript) goes to
  `$TMPDIR/executor-journeys/latest/after/<id>/`, or `--evidence <dir>` outside any git checkout.
- `--workers <1..9>` sets parallel journeys. The printed seed replays the order: `LAB_SEED=<seed>`.
- On a shared host, run these through `bun run remote` (see `AGENTS.md`).
