import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { readFileSync } from "node:fs";
import { Effect, FileSystem, Path, Schema } from "effect";
import { publishInto } from "../../packages/apps/scripts/publish-build.ts";
import declarations from "./apps-build-publish.verifies.ts";

const Place = Schema.Literals(["js/index.js", "js/chunk.js", "types/a.d.ts", "runtime.json", "js"]);
const Content = Schema.Literals(["a", "b", "c"]);
const Tree = Schema.Array(Schema.Struct({ place: Place, content: Content })).check(
  Schema.isBetweenLength(0, 5),
);

const consistent = (entries: ReadonlyArray<{ place: string; content: string }>) => {
  const files = new Map<string, string>();
  for (const { place, content } of entries) {
    const clashes = [...files.keys()].some(
      (other) => other.startsWith(`${place}/`) || place.startsWith(`${other}/`),
    );
    if (!clashes) files.set(place, `${place}:${content}\n`);
  }
  return files;
};

tests(declarations, {
  "a-reader-always-finds-a-complete-build": property(
    { before: Tree, after: Tree },
    ({ before, after }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "apps-build-publish-" });
          const target = path.join(root, "dist");
          const built = path.join(root, ".apps-build-test");
          const old = consistent(before);
          const next = consistent(after);
          const write = (base: string, files: ReadonlyMap<string, string>) =>
            Effect.forEach(
              [...files],
              ([place, text]) =>
                fs
                  .makeDirectory(path.dirname(path.join(base, place)), { recursive: true })
                  .pipe(Effect.andThen(fs.writeFileString(path.join(base, place), text))),
              { discard: true },
            );
          yield* fs.makeDirectory(target);
          yield* write(target, old);
          yield* fs.makeDirectory(built);
          yield* write(built, next);
          const inode = (place: string) =>
            fs.stat(path.join(target, place)).pipe(Effect.map((info) => info.ino));
          const unchanged = [...next].filter(([place, text]) => old.get(place) === text);
          const inodes = yield* Effect.forEach(unchanged, ([place]) => inode(place));
          const read = (place: string) =>
            fs.readFileString(path.join(target, place)).pipe(Effect.orElseSucceed(() => undefined));
          const readNow = (place: string) => {
            try {
              return readFileSync(path.join(target, place), "utf8");
            } catch {
              return undefined;
            }
          };
          const seen: Array<string> = [];
          const look = async () => {
            for (const place of new Set([...old.keys(), ...next.keys()])) {
              const text = readNow(place);
              const inBoth = old.has(place) && next.has(place);
              if (inBoth && text === undefined) seen.push(`${place} was missing`);
              if (text !== undefined && text !== old.get(place) && text !== next.get(place))
                seen.push(`${place} held neither build's bytes`);
            }
          };
          yield* Effect.promise(() => publishInto(built, target, { afterEach: look }));
          expect(seen).toEqual([]);
          const left = yield* fs.readDirectory(target, { recursive: true });
          const files = [];
          for (const entry of left)
            if ((yield* fs.stat(path.join(target, entry))).type === "File") files.push(entry);
          expect(files.toSorted()).toEqual([...next.keys()].toSorted());
          for (const [place, text] of next) expect(yield* read(place)).toBe(text);
          expect(yield* Effect.forEach(unchanged, ([place]) => inode(place))).toEqual(inodes);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  ),
});
