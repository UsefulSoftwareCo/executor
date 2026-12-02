# The feature map

The feature map says what Executor does, from the point of view of the person or agent using it.
Journeys and in-process tests name its behaviors, and the gate plans and reports by them, so a
product change that adds or changes something a user can see starts here.

## Words

- **Area**: a fixed group of features (`areas` in `journeys/src/contracts/feature.ts`). A feature's
  file lives in the folder of its area.
- **Feature**: something a person or agent can do, with an id `area.name`, a title and a one-line
  summary. One module per feature: `journeys/src/features/<area>/<name>.ts`, collected in
  `journeys/src/features/index.ts`.
- **Surface**: where a person or agent meets the product (`surfaces` in
  `journeys/src/contracts/feature.ts`): the three dashboards, the three HTTP APIs, the desktop app,
  the CLI, MCP, and the docs and marketing sites.
- **Reach**: how a feature is reached on one surface: the steps as the product labels them (sidebar
  item, button, command) and the **entrypoints** behind them (web routes, HTTP endpoints, CLI
  commands, MCP tools, desktop channels). A feature exists on exactly the surfaces it has a reach on.
- **Behavior**: one observable outcome of a feature, with an id unique in the feature, an
  `outcome` (`works`, `refuses` or `fails`), what the person `observed`, and the `proof`: the end
  state that shows it happened. Each is one plain sentence with no file names. `surfaces` narrows a
  behavior to some of the feature's surfaces. Its full id is `area.feature/behavior`.

`journeys/src/features/apps/rename-app.ts` is a short complete example; `hosted(...)` and
`hostedApi(...)` in `journeys/src/implementation/build.ts` write one reach for both Cloud and
self-host.

## Adding or changing a feature or behavior

1. Edit or add the module under `journeys/src/features/<area>/`, and list a new one in
   `journeys/src/features/index.ts`.
2. Run `bun run features`. It checks the map and the journeys and regenerates:
   - `surface/features.md`, the map as text;
   - `surface/journeys.md`, each behavior on each surface with its journey, its block or neither;
   - `journeys/src/generated/behaviors.ts`, the `BehaviorId` type every journey and test is typed by.
3. Prove each new behavior on each surface it names: a journey, an in-process test, or a block
   that says why not yet ([proving a change](../../../notes/proving-a-change.md)).
4. Commit the map and the regenerated files together. `bun run features:check` (a step of
   `bun run check`) fails when they are stale or when the map has a problem.

Renaming or removing a behavior breaks, at compile time, every journey and test that names it;
move or delete them in the same change. `bun run tests:check` fails until a test whose behavior is
gone goes too.

## Entrypoints

Every entrypoint the product serves must be claimed by a feature's reach or listed, with a reason,
in `journeys/src/unclaimed.ts`. `bun run surface` regenerates the product's surface snapshots under
`surface/` and writes `surface/entrypoints.txt`, which joins each entrypoint to the features that
claim it; `bun run surface:check` (a step of `bun run check`) fails when an entrypoint is served and
unclaimed, or claimed and not served. Write keys as the product does: web routes as router paths
(`/apps/$appId`), HTTP as `METHOD /path/:param`, CLI as the full command (`executor apps deploy`).

## When the map and the product disagree

The map is a claim about the product. When a journey shows the product doing something else, do not
bend the journey to pass. Decide which is wrong:

- the map was written wrongly (the behavior never existed as described): correct the map, in its
  own commit, saying why;
- the product is wrong: block the behavior with `product defect:` and report it;
- it is unclear which is intended: block it with `map and product disagree:`, describing both, and
  report it to the owner.

See [journeys](../../README.md#the-blocked-list) for how a block is written.
