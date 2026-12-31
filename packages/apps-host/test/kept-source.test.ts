import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { keptFile, onBun, sourceReads } from "../testing/kept-source.ts";
import declarations from "./kept-source.verifies.ts";

const sizes = [4, 5, 8, 14].map((mebibytes) => mebibytes * 1024 * 1024);
const Text = Schema.String.check(Schema.isMinLength(1));

tests(declarations, {
  "a-running-app-has-source-and-versions": property(
    { first: Text, second: Text },
    ({ first, second }) =>
      Effect.gen(function* () {
        const app = sourceReads([
          { id: "dpl_first", content: first },
          { id: "dpl_second", content: second },
        ]);
        expect(yield* app.source()).toEqual({ id: "dpl_second", content: second });
        expect(yield* app.source("dpl_first")).toEqual({ id: "dpl_first", content: first });
        expect(yield* app.versions()).toEqual(["dpl_second", "dpl_first"]);
        expect(yield* Effect.flip(app.source("dpl_gone"))).toMatchObject({
          _tag: "VersionNotFound",
        });
        expect(yield* Effect.flip(app.source("dpl_first", "someone"))).toMatchObject({
          _tag: "VersionNotFound",
        });
        expect(yield* app.versions("someone")).toEqual([]);

        const undeployed = sourceReads([]);
        expect(yield* Effect.flip(undeployed.source())).toMatchObject({ _tag: "AppNotDeployed" });
        expect(yield* undeployed.versions()).toEqual([]);
      }),
  ),
  "large-files-read-exactly": property(
    {},
    () =>
      Effect.gen(function* () {
        const onNode = yield* Effect.forEach(sizes, keptFile);
        expect(onNode).toEqual(onNode.map(({ wanted }) => ({ wanted, read: wanted })));
        expect(yield* onBun(sizes)).toEqual(onNode);
      }),
    { runs: 1 },
  ),
});
