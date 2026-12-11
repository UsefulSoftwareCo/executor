import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import type { Journey } from "../src/contracts/journey.ts";
import { checkDefaultAppAbsent } from "../src/implementation/default-app.ts";
import { noAccess } from "../src/journeys/switch-organization.ts";
import declarations from "./default-app.verifies.ts";

const marks = [
  {
    shown: '  - link "Open Executor":\n    - /url: /org/lab/apps/app_1',
    what: "the default app's card on the Apps page",
  },
  { shown: "  - text: Your Executor access", what: "the default app's account" },
  { shown: '  - heading "Apps3" [level=1]', what: "the Apps page's count of apps" },
  {
    shown: "  - text: 2 apps and 1 account",
    what: "the organisation's count of apps and accounts",
  },
  { shown: '  "name": "Executor",', what: "the default app in a listing" },
] as const;
const line = Schema.Literals([
  '  - heading "Organization unavailable" [level=1]',
  '  - button "Organization: Lab"',
  "  - text: Groups",
  '  "name": "Notebook",',
]);

const recording = (lines: ReadonlyArray<string>, extra?: string) =>
  ["- main:", ...lines, ...(extra === undefined ? [] : [extra])].join("\n") + "\n";

tests(declarations, {
  "refuses-a-recording-that-shows-it": property(
    {
      mark: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: marks.length - 1 })),
      lines: Schema.Array(line).check(Schema.isBetweenLength(0, 4)),
      file: Schema.Literals(["opened.aria.yml", "transcript.txt"]),
    },
    ({ mark, lines, file }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const { shown, what } = marks[mark] ?? marks[0];
        const cases: ReadonlyArray<{ readonly journey: Journey; readonly recorded: string }> = [
          { journey: { ...noAccess.cloud, id: "cloud-shows" }, recorded: recording(lines, shown) },
          { journey: { ...noAccess.cloud, id: "cloud-plain" }, recorded: recording(lines) },
          {
            journey: { ...noAccess.selfHost, id: "registry-shows", npmRegistry: "stand-in" },
            recorded: recording(lines, shown),
          },
          {
            journey: { ...noAccess.selfHost, id: "registry-plain", npmRegistry: "stand-in" },
            recorded: recording(lines),
          },
          {
            journey: { ...noAccess.selfHost, id: "self-host-shows" },
            recorded: recording(lines, shown),
          },
        ];
        for (const { journey, recorded } of cases) {
          const directory = path.join(root, "journeys/test/__journeys__", journey.id);
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.writeFileString(path.join(directory, file), recorded);
        }
        const problems = yield* checkDefaultAppAbsent(
          root,
          cases.map(({ journey }) => journey),
        );
        expect(problems.map((problem) => problem.journey)).toEqual([
          "cloud-shows",
          "registry-shows",
        ]);
        for (const problem of problems) {
          expect(problem.message).toContain(`${file} shows ${what}.`);
          expect(problem.message).toContain("no recording is excused from this rule");
          expect(problem.message).toContain("leavesOut");
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
});
