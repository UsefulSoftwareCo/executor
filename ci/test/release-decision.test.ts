import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, FileSystem, Path, Schema } from "effect";
import { ProductId, type ProductKey } from "../src/contracts/products.ts";
import { StoredProduct } from "../src/contracts/store.ts";
import { closure, plan, resolveKeys, type Resolved } from "../src/implementation/engine.ts";
import type { SourceTree } from "../src/implementation/inputs.ts";
import { noCheck, type Recipe } from "../src/implementation/recipe.ts";
import { decideProducts, decisionScope } from "../src/implementation/release-decision.ts";
import { localStore } from "../src/implementation/store-local.ts";
import declarations from "./release-decision.verifies.ts";

const size = 9;
const version = "2.0.0-beta.7";
const StoredJson = Schema.fromJsonString(StoredProduct);
const idOf = (index: number) => Schema.decodeUnknownSync(ProductId)(`p${index}`);

const recipeOf = (index: number, needs: ReadonlyArray<number>, versioned: boolean): Recipe => ({
  id: idOf(index),
  target: "neutral",
  versioned,
  needsSigning: false,
  buildsOn: ["linux"],
  sources: [],
  needs: needs.map(idOf),
  values: { index: String(index) },
  outputs: () => [],
  writesSourceTree: false,
  build: () => Effect.void,
  check: noCheck,
});

const source: SourceTree = {
  root: "/nowhere",
  commit: "0".repeat(40),
  tree: "clean",
  files: [],
  digest: () => Effect.die(new Error("this graph reads no source files")),
  matching: () => [],
};

const record = (id: ProductId, key: ProductKey): StoredProduct => ({
  id,
  target: "neutral",
  key,
  versioned: false,
  finish: "final",
  inputs: [],
  files: [],
  seconds: 0,
  builtOn: "test",
  storedAt: "2026-11-28T00:00:00.000Z",
  archive: { bytes: 0, sha256: "0".repeat(64) },
});

const storeHolding = (stored: ReadonlyArray<Resolved>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "release-decision-" });
    for (const item of stored) {
      const entry = path.join(directory, item.recipe.id, item.key);
      yield* fs.makeDirectory(entry, { recursive: true });
      yield* fs.writeFileString(
        path.join(entry, "record.json"),
        Schema.encodeSync(StoredJson)(record(item.recipe.id, item.key)),
      );
    }
    return localStore(directory);
  });

const flags = Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(size, size));

export default tests(declarations, {
  "jobs-from-one-plan": property(
    {
      edges: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(size * size, size * size)),
      versioned: flags,
      release: flags,
      stored: flags,
      windows: flags,
      mac: flags,
      linux: flags,
      intruder: Schema.Boolean,
    },
    (input) =>
      Effect.gen(function* () {
        const recipes = new Map(
          Array.from({ length: size }, (_, index) => {
            const needs = Array.from({ length: index }, (_, need) => need).filter(
              (need) => input.edges[index * size + need] === true,
            );
            const recipe = recipeOf(index, needs, input.versioned[index] === true);
            return [recipe.id, recipe] as const;
          }),
        );
        const chosen = (picked: ReadonlyArray<boolean>) =>
          Array.from({ length: size }, (_, index) => index)
            .filter((index) => picked[index] === true)
            .map(idOf);
        const release = chosen(input.release).length > 0 ? chosen(input.release) : [idOf(size - 1)];
        const planned = new Set(closure(recipes, release).map((recipe) => recipe.id));
        const within = (picked: ReadonlyArray<boolean>) =>
          chosen(picked).filter((id) => planned.has(id));
        const outsider = [...recipes.keys()].find((id) => !planned.has(id));
        const jobs = {
          windows: within(input.windows),
          mac: within(input.mac),
          linux: [
            ...within(input.linux),
            ...(input.intruder && outsider !== undefined ? [outsider] : []),
          ],
        };
        const leaves = input.intruder && outsider !== undefined;
        const everything = yield* resolveKeys(
          source,
          closure(recipes, [...recipes.keys()]),
          version,
        );
        const held = new Set(chosen(input.stored));
        const store = yield* storeHolding(
          [...everything.values()].filter((item) => held.has(item.recipe.id)),
        );
        const scope = decisionScope(recipes, release, jobs);
        expect(scope.problems.length > 0).toBe(leaves);
        const decided = yield* Effect.exit(
          decideProducts({ recipes, source, version, release, jobs }).pipe(Effect.provide(store)),
        );
        if (leaves) {
          expect(Exit.isFailure(decided)).toBe(true);
          return;
        }
        const alone = (products: ReadonlyArray<ProductId>) =>
          Effect.gen(function* () {
            const resolved = yield* resolveKeys(source, closure(recipes, products), version);
            const entries = yield* plan(resolved).pipe(Effect.provide(store));
            return entries
              .filter((entry) => entry.action !== "reuse")
              .map((entry) => entry.resolved.recipe.id);
          });
        expect(Exit.isSuccess(decided)).toBe(true);
        if (!Exit.isSuccess(decided)) return;
        expect(decided.value.release).toEqual(yield* alone(release));
        for (const job of ["windows", "mac", "linux"] as const)
          expect([job, decided.value.jobs[job]]).toEqual([job, yield* alone(jobs[job])]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 200 },
  ),
});
