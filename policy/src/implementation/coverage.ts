import {
  allFeatures,
  areas,
  behaviorSurfaces,
  claimedEntrypoints,
  type FeatureMap,
  type Journey,
} from "@executor-js/journeys";
import type { Invariant, UnprovenCheck } from "../contracts/test.ts";
import type { DeclaredTest } from "./check.ts";
import type { Endpoint } from "./endpoints.ts";

const code = (text: string) => `\`${text}\``;
const byCodePoint = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) => {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (cells: ReadonlyArray<string>) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`;
  return [line(header), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)];
};

const states = ["both", "journey only", "test only", "neither"] as const;
type State = (typeof states)[number];
const stateOf = (journeys: number, tests: number): State =>
  journeys > 0 && tests > 0
    ? "both"
    : journeys > 0
      ? "journey only"
      : tests > 0
        ? "test only"
        : "neither";

const scopeServer: Readonly<Record<string, string>> = {
  "http local": "local",
  "http cloud": "cloud",
  "http self-host": "self-host",
};

export interface TestCoverage {
  readonly map: FeatureMap;
  readonly journeys: ReadonlyArray<Journey>;
  readonly tests: ReadonlyArray<DeclaredTest>;
  readonly endpoints: ReadonlyArray<Endpoint>;
  readonly invariants: Readonly<Record<string, Invariant>>;
  readonly checks: ReadonlyArray<string>;
  readonly unproven: Readonly<Record<string, UnprovenCheck>>;
}

const coverageRows = (input: TestCoverage) => {
  const testsNaming = (id: string) =>
    input.tests
      .filter((test) => test.verifies.includes(id))
      .map((test) => test.id)
      .toSorted(byCodePoint);
  const journeysProving = (id: string) =>
    input.journeys
      .filter((journey) => journey.proves.some((behavior) => behavior === id))
      .map((journey) => `${journey.id} (${journey.surface})`)
      .toSorted(byCodePoint);
  const behaviorRows: Array<{ area: string; line: string; state: State }> = [];
  for (const feature of allFeatures(input.map))
    for (const behavior of feature.behaviors) {
      const id = `${feature.id}/${behavior.id}`;
      const journeys = journeysProving(id);
      const tests = testsNaming(id);
      const state = stateOf(journeys.length, tests.length);
      const parts = [
        journeys.length > 0 ? `journey ${journeys.map(code).join(", ")}` : undefined,
        tests.length > 0 ? `test ${tests.map(code).join(", ")}` : undefined,
      ].filter((part) => part !== undefined);
      behaviorRows.push({
        area: feature.id.slice(0, feature.id.indexOf(".")),
        state,
        line: `- ${code(id)} (${behavior.outcome}; ${behaviorSurfaces(feature, behavior).join(", ")}): ${parts.length > 0 ? parts.join("; ") : "neither"}`,
      });
    }
  const claimed = claimedEntrypoints(input.map);
  const featuresAt = (endpoint: Endpoint): ReadonlyArray<string> => {
    const server = scopeServer[endpoint.scope];
    const list =
      server === "local" || server === "cloud" || server === "self-host"
        ? claimed.http[server]
        : endpoint.scope === "cli"
          ? claimed.cli
          : endpoint.scope === "mcp"
            ? claimed.mcpTools
            : endpoint.scope === "ipc"
              ? claimed.ipc
              : claimed.webRoutes[endpoint.scope.slice(4) as keyof typeof claimed.webRoutes];
    return list.find((entry) => entry.key === endpoint.key)?.features ?? [];
  };
  const endpointRows = input.endpoints.map((endpoint) => {
    const features = new Set(featuresAt(endpoint));
    const journeys = input.journeys
      .filter((journey) => features.has(journey.feature))
      .map((journey) => journey.id)
      .toSorted(byCodePoint);
    const tests = testsNaming(endpoint.id);
    const parts = [
      journeys.length > 0 ? `feature journey ${journeys.map(code).join(", ")}` : undefined,
      tests.length > 0 ? `test ${tests.map(code).join(", ")}` : undefined,
    ].filter((part) => part !== undefined);
    return {
      scope: endpoint.scope,
      state: stateOf(journeys.length, tests.length),
      line: `- ${code(endpoint.id)}: ${parts.length > 0 ? parts.join("; ") : "neither"}`,
    };
  });
  return { behaviorRows, endpointRows };
};

export const renderTestCounts = (input: TestCoverage): string => {
  const { behaviorRows, endpointRows } = coverageRows(input);
  const count = <Row extends { readonly state: State }>(rows: ReadonlyArray<Row>) =>
    states.map((state) => String(rows.filter((row) => row.state === state).length));
  const behaviorTable = table(
    ["Area", "Behaviors", ...states],
    [
      ...areas
        .map((area) => behaviorRows.filter((row) => row.area === area))
        .filter((rows) => rows.length > 0)
        .map((rows) => [code(rows[0]?.area ?? ""), String(rows.length), ...count(rows)]),
      ["all", String(behaviorRows.length), ...count(behaviorRows)],
    ],
  );
  const scopes = [...new Set(endpointRows.map((row) => row.scope))];
  const endpointTable = table(
    ["Scope", "Entrypoints", ...states],
    [
      ...scopes.map((scope) => {
        const rows = endpointRows.filter((row) => row.scope === scope);
        return [code(scope), String(rows.length), ...count(rows)];
      }),
      ["all", String(endpointRows.length), ...count(endpointRows)],
    ],
  );
  return [...behaviorTable, "", ...endpointTable].join("\n");
};

export const renderTestCoverage = (input: TestCoverage): string => {
  const { behaviorRows, endpointRows } = coverageRows(input);
  const scopes = [...new Set(endpointRows.map((row) => row.scope))];
  const invariantLines = Object.entries(input.invariants).map(
    ([id, invariant]) =>
      `- ${code(id)} in ${code(invariant.file)}: ${invariant.rule} No surface shows it: ${invariant.whyNoSurface}`,
  );
  const checkLines = input.checks.map((check) => {
    const proving = input.tests
      .filter((test) => test.check === check)
      .map((test) => code(test.id))
      .toSorted(byCodePoint);
    const unproven = input.unproven[check];
    return `- ${code(check)}: ${proving.length > 0 ? `shown failing by ${proving.join(", ")}` : `not shown failing yet: ${unproven?.why ?? "no test"}`}`;
  });
  const knownDefects = input.tests.flatMap((test) =>
    Object.entries(test.knownDefects).map(
      ([id, entry]) =>
        `- ${code(test.id)} / ${code(id)}: ${entry.defect} Smallest case: ${entry.smallest}`,
    ),
  );
  return [
    "# Test coverage",
    "",
    "Generated by `bun run tests` from the journeys, the `*.verifies.ts` declarations beside the in-process and hosted tests, the feature map and `surface/entrypoints.txt`. It prints the totals. Do not edit this file by hand.",
    "",
    "A behavior counts for a journey when a journey proves it, and for a test when an in-process or hosted test names it. Journeys name behaviors, not entrypoints, so a feature journey listed for an entrypoint says only that a feature claiming it has a journey; it does not say the journey called it.",
    "",
    "## Invariants",
    "",
    "The only tests that reach code without a public surface. Each states a rule over pure code, as a property; the list is `policy/src/invariants.ts`.",
    "",
    ...invariantLines,
    "",
    "## Checks",
    "",
    "Each step of `bun run check` and each custom lint rule, with the check test that runs it on a small violating input and asserts it names the violation. A check listed as not shown failing is in `policy/src/checks.ts` with the reason.",
    "",
    ...checkLines,
    "",
    "## Known defects",
    "",
    `The green result stands on ${knownDefects.length} known ${knownDefects.length === 1 ? "defect" : "defects"}. A test answers each one's smallest case as recorded on every run, and fails, saying the defect looks fixed, when it stops; any other answer the test does not expect still fails it.`,
    "",
    ...knownDefects,
    ...(knownDefects.length === 0 ? [] : [""]),
    "## Every behavior",
    "",
    ...areas.flatMap((area) => {
      const rows = behaviorRows.filter((row) => row.area === area);
      return rows.length === 0 ? [] : [`### ${code(area)}`, "", ...rows.map((row) => row.line), ""];
    }),
    "## Every entrypoint",
    "",
    ...scopes.flatMap((scope) => [
      `### ${code(scope)}`,
      "",
      ...endpointRows.filter((row) => row.scope === scope).map((row) => row.line),
      "",
    ]),
  ].join("\n");
};
