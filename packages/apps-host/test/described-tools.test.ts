import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { withSkillsHost } from "../testing/deployment-skills.ts";
import {
  allowing,
  askedPaths,
  describePaths,
  installShops,
  listReads,
  otherPaths,
  readingWholeLists,
  sharedPaths,
} from "../testing/described-tools.ts";
import declarations from "./described-tools.verifies.ts";

const some = <const Paths extends ReadonlyArray<string>>(paths: Paths, most: number) =>
  Schema.Array(Schema.Literals(paths)).check(Schema.isMinLength(1), Schema.isMaxLength(most));

tests(declarations, {
  "existing-names-are-read-alone": property(
    { paths: some(sharedPaths, 20) },
    ({ paths }) =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          yield* installShops(host);
          const { value, statements } = yield* host.statements(
            describePaths(host.request(), paths),
          );
          expect(value.items).toHaveLength(paths.length);
          expect(value.missing).toEqual([]);
          const apps = new Set(paths.map((path) => path.includes("till")));
          expect(listReads(statements)).toEqual([...apps].map(() => "named"));
        }),
      ),
    { runs: 2 },
  ),
  "same-answer-as-from-the-whole-list": property(
    { asks: Schema.Array(some(askedPaths, 4)).check(Schema.isMaxLength(12)) },
    ({ asks }) =>
      withSkillsHost(
        (host) =>
          Effect.gen(function* () {
            const { shop, asked } = yield* installShops(host);
            const { missing } = yield* describePaths(host.request(), askedPaths);
            expect(missing.map(({ path }) => path)).toEqual(otherPaths);
            const each = askedPaths.map((path) => [path]);
            const mixed = otherPaths.map((path) => [sharedPaths[0], path]);
            for (const restrict of [undefined, allowing(shop, ["get_invoice", "twice"])])
              for (const paths of [...each, ...mixed, ...asks]) {
                asked.length = 0;
                const whole = yield* describePaths(
                  readingWholeLists(host.request(restrict)),
                  paths,
                );
                const askedForWhole = asked.splice(0);
                const answer = yield* describePaths(host.request(restrict), paths);
                expect(JSON.stringify(answer)).toBe(JSON.stringify(whole));
                expect(asked.toSorted()).toEqual(askedForWhole.toSorted());
              }
          }),
        { refreshEveryMs: 0 },
      ),
    { runs: 2 },
  ),
});
