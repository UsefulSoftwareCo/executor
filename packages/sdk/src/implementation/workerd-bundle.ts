import { build } from "esbuild";
import { Effect, Path } from "effect";
import type { Module } from "@alchemy.run/cloudflare-runtime/core";
import { RuntimeBuildFailed } from "../contracts/runtime.ts";

export const bundleWorkerdHost = Effect.gen(function* () {
  const path = yield* Path.Path;
  const directory = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)));
  const outdir = path.join(directory, ".runtime-host");
  const compiled = yield* Effect.tryPromise(() =>
    build({
      entryPoints: { main: path.join(directory, "workerd-entry.js") },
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
  const modules: Module[] = [];
  for (const file of compiled.outputFiles) {
    const name = path.relative(outdir, file.path).split(path.sep).join("/");
    modules.push({
      name,
      ...(file.path.endsWith(".wasm")
        ? { type: "Wasm" as const, content: file.contents }
        : { type: "ESModule" as const, content: file.text }),
    });
  }
  modules.sort((a, b) =>
    a.name === "main.js" ? -1 : b.name === "main.js" ? 1 : a.name.localeCompare(b.name),
  );
  return modules;
}).pipe(Effect.mapError(() => new RuntimeBuildFailed({ stage: "compile" })));

export const workerdHostModules = bundleWorkerdHost;
