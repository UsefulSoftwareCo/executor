import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path } from "effect";
import { PageBuilder } from "../src/node/page-build.ts";
import { sandboxedPageBuilder } from "../src/node/page-build-sandboxed.ts";

const [appDirectory, workDirectory, appsDirectory] = process.argv.slice(2);
if (appDirectory === undefined || workDirectory === undefined)
  throw new Error("usage: sandboxed-build <app directory> <work directory>");

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source: Record<string, string | Uint8Array> = {};
  for (const entry of yield* fs.readDirectory(appDirectory, { recursive: true })) {
    if (entry.split(path.sep).includes("node_modules")) continue;
    const full = path.join(appDirectory, entry);
    if ((yield* fs.stat(full)).type !== "File") continue;
    source[entry.split(path.sep).join("/")] = yield* fs.readFile(full);
  }
  const appsPackage: Record<string, string> = {};
  if (appsDirectory !== undefined)
    for (const entry of yield* fs.readDirectory(appsDirectory, { recursive: true })) {
      const full = path.join(appsDirectory, entry);
      if ((yield* fs.stat(full)).type === "File")
        appsPackage[entry.split(path.sep).join("/")] = yield* fs.readFileString(full);
    }
  const builder = yield* Effect.provide(
    PageBuilder,
    sandboxedPageBuilder({
      directory: workDirectory,
      appsPackage,
      ...(process.env.SANDBOX_MEMORY_MB === undefined
        ? {}
        : { memoryBytes: Number(process.env.SANDBOX_MEMORY_MB) * 1024 ** 2 }),
      ...(process.env.SANDBOX_SECONDS === undefined
        ? {}
        : { buildTimeout: `${Number(process.env.SANDBOX_SECONDS)} seconds` as const }),
    }),
  );
  const built = yield* Effect.result(builder.build(source));
  if (built._tag === "Failure") return { failed: built.failure };
  const page = built.success;
  if (page.builtBy === "none") return { notBuilt: page.message };
  return {
    builtBy: page.builtBy,
    files: page.files.map((file) => file.path),
    confinement: yield* Effect.forEach(
      page.files.filter((file) => file.path === "confinement.json"),
      (file) =>
        Effect.map(file.read, (bytes) => JSON.parse(new TextDecoder().decode(bytes)) as unknown),
    ).pipe(Effect.map((found) => found[0])),
  };
}).pipe(Effect.provide(NodeServices.layer));

console.log(JSON.stringify(await Effect.runPromise(program), null, 2));
