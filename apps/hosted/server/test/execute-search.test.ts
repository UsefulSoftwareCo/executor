import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { executeSearchDatabase, executeSearchHost } from "../testing/execute-search.ts";
import declarations from "./execute-search.verifies.ts";

const Apps = Schema.Int.check(Schema.isBetween({ minimum: 20, maximum: 30 }));
const search = { query: "notes", limit: 50 };
const program = `return await tools.search(${JSON.stringify(search)})`;

tests(declarations, {
  "reads-its-apps-together": property(
    { apps: Apps },
    ({ apps }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(apps);
        yield* host.call("search", search);
        const bySearch = yield* host.call("search", search);
        const byProgram = yield* host.call("execute", { code: program });

        const found = byProgram.result.structuredContent.execution.value;
        expect(found.items).toHaveLength(apps);
        expect(found.items).toEqual(bySearch.result.structuredContent.items);
        expect(byProgram.statements.toSorted()).toEqual(bySearch.statements.toSorted());
        expect(byProgram.statements.length).toBeLessThan(apps);
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 2 },
  ),
  "a-failed-shared-read-loses-no-app": property(
    { apps: Apps },
    ({ apps }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(apps);
        host.sharedRead.fails = true;
        for (const tools of ["not indexed yet", "indexed"]) {
          const { result } = yield* host.call("execute", { code: program });
          expect(result.structuredContent.execution.value.items, tools).toHaveLength(apps);
        }
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 1 },
  ),
  "an-app-unshared-after-the-read-cannot-be-called": property(
    { unshared: Schema.Literals([0, 1]), shared: Schema.Literals([2, 3]) },
    ({ unshared, shared }) =>
      Effect.gen(function* () {
        const host = yield* executeSearchHost(4);
        yield* host.call("search", search);
        host.sharedRead.afterwards = host.unshare(unshared);
        const { result } = yield* host.call("execute", {
          code: `const { items } = await tools.search(${JSON.stringify(search)});
            const call = (app) => tools[app].find({}).then(() => "ran", () => "refused");
            return {
              found: items.length,
              unshared: await call("notes-${unshared}"),
              shared: await call("notes-${shared}"),
            };`,
        });

        expect(result.structuredContent.execution.value).toEqual({
          found: 4,
          unshared: "refused",
          shared: "ran",
        });
        expect(host.called).toEqual([`app_${shared}`]);
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 2 },
  ),
});
