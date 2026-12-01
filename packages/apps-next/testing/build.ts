/**
 * The build step for a new-format app, as the platform runs it: bundle the
 * app's `index.ts` with its own Effect and this package's runtime wrapper into
 * one ES module whose `App` export is the Durable Object class the host loads.
 *
 * `platform: "browser"` keeps Node built-ins out, as the worker bundler would.
 *
 *   node testing/build.ts <appDir> <outFile>
 */
import { build } from "esbuild";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { entrySource } from "../src/entry.ts";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appsSrc = path.resolve(here, "../src");
const appsPackage = JSON.parse(readFileSync(path.resolve(here, "../package.json"), "utf8"));

export const buildApp = async (appDir: string, outFile: string) => {
  appDir = path.resolve(appDir);
  const migrations = (() => {
    try {
      return readdirSync(path.join(appDir, "migrations"));
    } catch {
      return [];
    }
  })();
  const effectVersion = JSON.parse(
    readFileSync(path.resolve(here, "../node_modules/effect/package.json"), "utf8"),
  ).version;
  const entry = entrySource({
    migrations,
    appsVersion: appsPackage.version,
    effectVersion,
    runtimeOptions: {
      ...(process.env.APPS_RETENTION_SCHEDULED_MS === undefined &&
      process.env.APPS_RETENTION_WORKFLOW_MS === undefined
        ? {}
        : {
            retention: {
              ...(process.env.APPS_RETENTION_SCHEDULED_MS === undefined
                ? {}
                : { scheduledMs: Number(process.env.APPS_RETENTION_SCHEDULED_MS) }),
              ...(process.env.APPS_RETENTION_WORKFLOW_MS === undefined
                ? {}
                : { workflowMs: Number(process.env.APPS_RETENTION_WORKFLOW_MS) }),
            },
          }),
      ...(process.env.APPS_RUNNER_STORAGE === undefined
        ? {}
        : { runnerStorage: process.env.APPS_RUNNER_STORAGE }),
      ...(process.env.APPS_SHARDS === undefined
        ? {}
        : { shardsPerGroup: Number(process.env.APPS_SHARDS) }),
      ...(process.env.APPS_STARTUP_MS === undefined
        ? {}
        : { startupMs: Number(process.env.APPS_STARTUP_MS) }),
      ...(process.env.APPS_JOB_GUARD === undefined
        ? {}
        : { jobGuard: process.env.APPS_JOB_GUARD === "1" }),
    },
  });

  const started = Date.now();
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: appDir,
      sourcefile: "executor-app-entry.ts",
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2023",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:workers"],
    loader: { ".md": "text", ".sql": "text" },
    minify: true,
    metafile: true,
    outfile: outFile,
    nodePaths: [path.resolve(here, "../node_modules")],
    plugins: [
      {
        name: "apps",
        setup(b) {
          b.onResolve({ filter: /^apps(\/.*)?$/ }, (args) => {
            const sub = args.path === "apps" ? "index" : args.path.slice("apps/".length);
            return { path: path.join(appsSrc, `${sub}.ts`) };
          });
        },
      },
    ],
  });
  const bytes = Object.values(result.metafile.outputs)[0]!.bytes;
  const inputs = Object.keys(result.metafile.inputs).map((input) =>
    path.relative(path.resolve(here, ".."), path.resolve(input)).split(path.sep).join("/"),
  );
  return { outFile, bytes, ms: Date.now() - started, effectVersion, inputs };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [appDir, outFile] = process.argv.slice(2);
  if (appDir === undefined || outFile === undefined)
    throw new Error("usage: build.ts <appDir> <outFile>");
  console.log(JSON.stringify(await buildApp(appDir, outFile)));
}
