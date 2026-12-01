import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { expandableOpenapiDocument, largeOpenapiDocument } from "../support/large-openapi.ts";

const origin = "https://api.example.test";
const prose = "Returns the service’s “state” — café → ✅ or 🔴.";
const sources = Effect.map(Path.Path, (path) => ({
  today: path.resolve("packages/apps/src/implementation/openapi-compile.ts"),
  copy: path.resolve(
    "packages/apps-next/src/internal/openapi/copied/implementation/openapi-compile.ts",
  ),
  script: path.resolve("packages/apps-next/testing/openapi/compile-hash.ts"),
}));

const Hashed = Schema.fromJsonString(
  Schema.Struct({
    effect: Schema.String,
    operations: Schema.Number,
    definitions: Schema.Number,
    hash: Schema.String,
  }),
);

const compiled = (module: string, document: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { script } = yield* sources;
    const child = yield* spawner.spawn(
      ChildProcess.make("bun", [script, module, document, origin]),
    );
    const text = yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString);
    expect(yield* child.exitCode).toBe(0);
    return yield* Schema.decodeUnknownEffect(Hashed)(text.trim());
  }).pipe(Effect.scoped);

layer(NodeServices.layer, { excludeTestServices: true })(
  "today's OpenAPI compiler and apps' copy of it",
  (it) => {
    it.effect.each([
      ["the 11 MB case", () => largeOpenapiDocument(origin, 377)],
      ["the 13.6 MB case", () => largeOpenapiDocument(origin, 1000, prose)],
      ["a document of recursive references", () => expandableOpenapiDocument(origin, 40, 200)],
    ] as const)(
      "compile %s identically, today's on its patched Effect and the copy on stock Effect",
      ([, make]) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { today, copy } = yield* sources;
          const document = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "openapi-equivalence-" }),
            "doc.json",
          );
          yield* fs.writeFileString(document, JSON.stringify(make()));
          const before = yield* compiled(today, document);
          const after = yield* compiled(copy, document);
          expect(before.effect).toContain("effect@4.1.4");
          expect(after.effect).toContain("packages/apps-next/node_modules/effect");
          expect(after.operations).toBeGreaterThan(200);
          expect(after).toMatchObject({
            operations: before.operations,
            definitions: before.definitions,
            hash: before.hash,
          });
        }).pipe(Effect.scoped),
      120_000,
    );
  },
);
