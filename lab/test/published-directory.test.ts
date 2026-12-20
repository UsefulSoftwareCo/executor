import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  completeMarker,
  publishDirectoryIn,
  type DirectoryStore,
} from "../src/implementation/published-directory.ts";
import declarations from "./published-directory.verifies.ts";

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const memoryStore = (turns: ReadonlyArray<number>) => {
  const directories = new Map<string, Map<string, string>>();
  let step = 0;
  const turn = Effect.suspend(() => {
    const count = turns[step % turns.length] ?? 0;
    step += 1;
    return Effect.forEach(Array.from({ length: count }), () => Effect.yieldNow, { discard: true });
  });
  const store: DirectoryStore = {
    exists: (path) =>
      turn.pipe(
        Effect.map(
          () =>
            directories.has(path) || directories.get(parentOf(path))?.has(nameOf(path)) === true,
        ),
      ),
    makeDirectory: (path) => turn.pipe(Effect.map(() => void directories.set(path, new Map()))),
    writeFile: (path, content) =>
      turn.pipe(Effect.map(() => void directories.get(parentOf(path))?.set(nameOf(path), content))),
    rename: (from, to) =>
      turn.pipe(
        Effect.map(() => {
          const moving = directories.get(from);
          if (moving === undefined) return "missing" as const;
          if ((directories.get(to)?.size ?? 0) > 0) return "occupied" as const;
          directories.delete(from);
          directories.set(to, moving);
          return "placed" as const;
        }),
      ),
    remove: (path) => turn.pipe(Effect.map(() => void directories.delete(path))),
  };
  return { store, directories };
};

tests(declarations, {
  "one-finished-directory-for-concurrent-builders": property(
    {
      turns: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }))).check(
        Schema.isBetweenLength(1, 12),
      ),
      builders: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 })),
      unfinished: Schema.Boolean,
    },
    ({ turns, builders, unfinished }) =>
      Effect.gen(function* () {
        const { store, directories } = memoryStore(turns);
        const target = "/lab/template";
        if (unfinished)
          directories.set(target, new Map([["content", "left by a build that never finished"]]));
        const outcomes = yield* Effect.forEach(
          Array.from({ length: builders }, (_, builder) => builder),
          (builder) =>
            publishDirectoryIn(store, target, (directory) =>
              store.writeFile(`${directory}/content`, `builder ${builder}`),
            ).pipe(
              Effect.map((outcome) => outcome as string),
              Effect.catchTag("UnfinishedDirectory", () => Effect.succeed("refused")),
            ),
          { concurrency: "unbounded" },
        );
        const published = directories.get(target);
        expect([...directories.keys()]).toEqual([target]);
        if (unfinished) {
          expect(outcomes.every((outcome) => outcome === "refused")).toBe(true);
          expect(published?.has(completeMarker)).toBe(false);
          expect(published?.get("content")).toBe("left by a build that never finished");
          return;
        }
        expect(published?.has(completeMarker)).toBe(true);
        expect(published?.get("content")).toMatch(/^builder \d+$/u);
        expect(outcomes.filter((outcome) => outcome === "built")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === "reused")).toHaveLength(builders - 1);
      }),
  ),
});
