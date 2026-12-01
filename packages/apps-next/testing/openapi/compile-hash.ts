import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const [modulePath, documentPath, origin] = process.argv.slice(2);
if (modulePath === undefined || documentPath === undefined || origin === undefined)
  throw new Error("usage: compile-hash.ts <openapi-compile.ts> <document.json> <origin>");
const compiler = (await import(pathToFileURL(modulePath).href)) as {
  readonly compileOpenApiDocument: (
    entry: { readonly name: string },
    document: unknown,
    options: { readonly allowedOrigin: string },
  ) => unknown;
};
const effectAt = createRequire(modulePath).resolve("effect");
const { Effect } = (await import(pathToFileURL(effectAt).href)) as {
  readonly Effect: { readonly runPromise: (effect: unknown) => Promise<unknown> };
};
const output = (await Effect.runPromise(
  compiler.compileOpenApiDocument({ name: "API" }, JSON.parse(readFileSync(documentPath, "utf8")), {
    allowedOrigin: origin,
  }),
)) as {
  readonly operations: ReadonlyArray<unknown>;
  readonly definitions: Readonly<Record<string, unknown>>;
  readonly skipped: ReadonlyArray<unknown>;
};
console.log(
  JSON.stringify({
    effect: effectAt,
    operations: output.operations.length,
    definitions: Object.keys(output.definitions).length,
    hash: createHash("sha256")
      .update(JSON.stringify({ o: output.operations, d: output.definitions, s: output.skipped }))
      .digest("hex"),
  }),
);
