export interface Fixture {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly scenario: string;
  readonly needs: ReadonlyArray<"test routes" | "collector" | "host processes">;
}

const lines = (...text: ReadonlyArray<string>) => text.map((line) => `${line}\n`).join("");

const scenario =
  (...imports: ReadonlyArray<string>) =>
  (...body: ReadonlyArray<string>) =>
    lines(
      ...imports,
      "",
      'describe("fixture", () => {',
      "  it.effect(scenarios.fixture.title, () =>",
      "    Effect.gen(function* () {",
      ...body.map((line) => `      ${line}`),
      "    }),",
      "  );",
      "});",
    );

const devtools = lines(
  "export const resetMembers = (base: string) => fetch(`${base}/api/devtools/members`);",
);

export const fixtures: ReadonlyArray<Fixture> = [
  {
    name: "a named import of a helper that calls /api/devtools",
    files: {
      "e2e/support/devtools.ts": devtools,
      "e2e/tests/fixture.spec.ts": scenario(
        'import { resetMembers } from "../support/devtools.ts";',
      )('yield* resetMembers("http://host");'),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: ["test routes"],
  },
  {
    name: "the same helper through a namespace import",
    files: {
      "e2e/support/devtools.ts": devtools,
      "e2e/tests/fixture.spec.ts": scenario('import * as h from "../support/devtools.ts";')(
        'yield* h.resetMembers("http://host");',
      ),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: ["test routes"],
  },
  {
    name: "the same helper re-exported under another name",
    files: {
      "e2e/support/devtools.ts": devtools,
      "e2e/support/index.ts": lines('export { resetMembers as reset } from "./devtools.ts";'),
      "e2e/tests/fixture.spec.ts": scenario('import { reset } from "../support/index.ts";')(
        'yield* reset("http://host");',
      ),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: ["test routes"],
  },
  {
    name: "a /proc reader behind export star, through a namespace import",
    files: {
      "e2e/support/processes.ts": lines(
        'export const hostProcesses = () => readDirectory("/proc");',
      ),
      "e2e/support/index.ts": lines('export * from "./processes.ts";'),
      "e2e/tests/fixture.spec.ts": scenario('import * as support from "../support/index.ts";')(
        "yield* support.hostProcesses();",
      ),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: ["host processes"],
  },
  {
    name: "an imported name exported again from a list",
    files: {
      "e2e/support/devtools.ts": devtools,
      "e2e/support/index.ts": lines(
        'import { resetMembers } from "./devtools.ts";',
        "export { resetMembers };",
      ),
      "e2e/tests/fixture.spec.ts": scenario('import { resetMembers } from "../support/index.ts";')(
        'yield* resetMembers("http://host");',
      ),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: ["test routes"],
  },
  {
    name: "a namespace member that needs nothing",
    files: {
      "e2e/support/devtools.ts": lines(devtools, 'export const health = () => fetch("/health");'),
      "e2e/tests/fixture.spec.ts": scenario('import * as h from "../support/devtools.ts";')(
        "yield* h.health();",
      ),
    },
    scenario: "e2e/tests/fixture.spec.ts",
    needs: [],
  },
];
