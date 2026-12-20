import type { Module } from "@alchemy.run/cloudflare-runtime/core";
import { build as esbuild } from "esbuild";
import { Effect, FileSystem, Path } from "effect";

const here = Effect.flatMap(Path.Path, (path) => path.fromFileUrl(new URL(".", import.meta.url)));

export const shippedVendor = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* here, "../../vendor");
});

export const hostModules = Effect.gen(function* () {
  const path = yield* Path.Path;
  const directory = yield* here;
  const outdir = path.join(directory, ".apps-host");
  const compiled = yield* Effect.tryPromise(() =>
    esbuild({
      entryPoints: { main: path.join(directory, "../worker/entry.ts") },
      outdir,
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd"],
      target: "es2022",
      write: false,
      external: ["cloudflare:*"],
      loader: { ".wasm": "copy" },
    }),
  );
  const modules: Module[] = compiled.outputFiles.map((file) => {
    const name = path.relative(outdir, file.path).split(path.sep).join("/");
    return file.path.endsWith(".wasm")
      ? { name, type: "Wasm" as const, content: file.contents }
      : { name, type: "ESModule" as const, content: file.text };
  });
  return modules.sort((a, b) =>
    a.name === "main.js" ? -1 : b.name === "main.js" ? 1 : a.name.localeCompare(b.name),
  );
});

export const appsPackage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* here;
  const root = path.join(directory, "../../../apps-next");
  const files: Record<string, string> = {
    "package.json": yield* fs.readFileString(path.join(root, "package.json")),
  };
  const walk = (directory: string): Effect.Effect<void, unknown, never> =>
    Effect.gen(function* () {
      for (const entry of yield* fs.readDirectory(path.join(root, directory))) {
        const relative = `${directory}/${entry}`;
        const info = yield* fs.stat(path.join(root, relative));
        if (info.type === "Directory") yield* walk(relative);
        else if (entry.endsWith(".ts") || entry.endsWith(".css"))
          files[relative] = yield* fs.readFileString(path.join(root, relative));
      }
    });
  yield* walk("src");
  if (files["src/runtime.ts"] === undefined)
    files["src/runtime.ts"] = yield* fs.readFileString(
      path.join(directory, "../../standin/runtime.js"),
    );
  return files;
});
