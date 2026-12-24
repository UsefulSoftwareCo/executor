import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import type { CodeFiles } from "../src/contracts/source.ts";

const appsDist = fileURLToPath(new URL("../../apps/dist/", import.meta.url));

const source = (index: number, functions: number) =>
  Array.from(
    { length: functions },
    (
      _,
      at,
    ) => `export const total${index}x${at} = (rows: ReadonlyArray<Record<string, unknown>>) => {
  const kept = rows.filter((row) => row["status${at}"] === "open" && Number(row["amount${at}"]) > ${at});
  if (kept.length === 0) throw new Error("No open rows for report ${index}");
  return { items: kept.map((row) => ({ name: String(row["name${at}"]), value: Number(row["amount${at}"]) * ${index} })), count: kept.length };
};`,
  ).join("\n");

const syntheticApp = (version: string): CodeFiles => {
  const modules = Array.from({ length: 200 }, (_, index) => index);
  return [
    {
      path: "index.ts",
      content: `import { defineApp, object, query, router, string } from "apps";
${modules.map((index) => `import * as m${index} from "./lib/m${index}.ts";`).join("\n")}
const all = [${modules.map((index) => `m${index}`).join(", ")}];
const count = query({ description: "Count", input: object({}), output: string() }, async () => String(all.length));
export default defineApp({}, { tools: router({ count }) });`,
    },
    {
      path: "package.json",
      content: JSON.stringify({ name: "large", type: "module", dependencies: { apps: version } }),
    },
    ...modules.map((index) => ({ path: `lib/m${index}.ts`, content: source(index, 40) })),
  ];
};

const memories: Array<WebAssembly.Memory> = [];

const compiler = (() => {
  let loaded: Promise<typeof import("../src/workerd-build.ts")> | undefined;
  return () =>
    (loaded ??= (async () => {
      register("../../apps-host/testing/bundler-in-node-hooks.mjs", import.meta.url);
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { userAgent: "Cloudflare-Workers" },
      });
      if (!("self" in globalThis)) Object.assign(globalThis, { self: globalThis });
      const instantiate = WebAssembly.instantiate;
      Object.assign(WebAssembly, {
        instantiate: async (module: WebAssembly.Module, imports: WebAssembly.Imports) => {
          const instance = await instantiate(module, imports);
          if (instance.exports.mem instanceof WebAssembly.Memory)
            memories.push(instance.exports.mem);
          return instance;
        },
      });
      return import("../src/workerd-build.ts");
    })());
})();

export const largeBuild = (lean: boolean) =>
  Effect.gen(function* () {
    const { compileWorkerApp } = yield* Effect.promise(compiler);
    const manifest = readFileSync(`${appsDist}package.json`, "utf8");
    const { version } = JSON.parse(manifest) as { readonly version: string };
    memories.length = 0;
    const compiled = yield* compileWorkerApp(
      syntheticApp(version),
      {
        apps: {
          version,
          files: Effect.succeed({
            "package.json": manifest,
            "runtime.json": readFileSync(`${appsDist}runtime.json`, "utf8"),
          }),
        },
      },
      [],
      lean,
    );
    return {
      megabytes: Math.max(...memories.map((memory) => memory.buffer.byteLength)) / 1024 / 1024,
      bundle: createHash("sha256").update(JSON.stringify(compiled.bundle)).digest("hex"),
      mapped: compiled.sourceMap !== undefined,
    };
  });
