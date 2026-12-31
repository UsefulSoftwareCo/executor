import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { buildCaches } from "../testing/build-caches.ts";
import declarations from "./build-cache-lookups.verifies.ts";

const Silent = Schema.Literals(["never-opens", "never-matches", "never-sends-the-body"]);
const slowestStorageRead = 3_000;

tests(declarations, {
  "a-silent-cache-leaves-time-for-storage": property(
    {
      answer: Schema.Union([Silent, Schema.Literals(["answers", "fails"])]),
      storageMillis: Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: slowestStorageRead }),
      ),
    },
    ({ answer, storageMillis }, { reached }) =>
      Effect.gen(function* () {
        const { cache, storage, parts, load } = yield* buildCaches;
        cache.state.answer = answer;
        storage.millis = storageMillis;
        const { exit, millis, recorded } = yield* load;
        expect(
          exit !== undefined && Exit.isSuccess(exit) ? exit.value.modules : exit,
        ).toMatchObject({
          ...parts.app,
          ...parts.framework,
        });
        expect(storage.reads).toEqual(["record", "framework"]);
        const silent = Schema.is(Silent)(answer);
        const source = silent ? "timeout" : "miss";
        expect(recorded).toMatchObject({
          "executor.build.cache": source,
          "executor.build.framework_cache": source,
        });
        expect(cache.writes).toHaveLength(silent ? 0 : 2);
        expect(millis - 2 * storageMillis).toBeLessThanOrEqual(silent ? 3_000 : 0);
        reached(answer);
      }),
    { mustReach: [...Silent.literals, "answers", "fails"] },
  ),
  "a-silent-cache-never-holds-a-deploy": property(
    { answer: Schema.Union([Silent, Schema.Literal("answers")]) },
    ({ answer }, { reached }) =>
      Effect.gen(function* () {
        const { cache, storage, load, saveAtDeploy } = yield* buildCaches;
        cache.state.answer = answer;
        const { exit, millis } = yield* saveAtDeploy;
        expect(exit === undefined ? "still waiting" : exit._tag).toBe("Success");
        expect(millis).toBeLessThanOrEqual(1_500);
        if (answer === "answers") {
          expect(cache.writes).toHaveLength(2);
          expect((yield* load).recorded).toMatchObject({
            "executor.build.cache": "hit",
            "executor.build.framework_cache": "hit",
          });
          expect(storage.reads).toEqual([]);
        }
        if (answer === "never-opens" || answer === "never-matches")
          expect(cache.writes).toEqual([]);
        reached(answer);
      }),
    { mustReach: [...Silent.literals, "answers"] },
  ),
});
