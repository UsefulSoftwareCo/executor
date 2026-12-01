import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const entry = fileURLToPath(new URL(`./${process.argv[2] ?? "plain-app"}.ts`, import.meta.url));
const src = fileURLToPath(new URL("../../src/", import.meta.url));

const result = await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  target: "es2022",
  write: false,
  metafile: true,
  platform: "neutral",
  mainFields: ["module", "main"],
  conditions: ["workerd", "worker", "browser"],
  loader: { ".md": "text", ".sql": "text" },
  alias: { apps: `${src}index.ts`, "apps/skills": `${src}skills/index.ts` },
  external: [
    "effect",
    "effect/*",
    "@effect/sql-sqlite-do",
    "@effect/sql-sqlite-do/*",
    "node:*",
    "cloudflare:*",
  ],
  logLevel: "error",
});
const output = Object.values(result.metafile.outputs)[0];
const skillsPartBytes = Object.entries(output?.inputs ?? {})
  .filter(([file]) => /src\/(Skills\.ts|skills\/)/u.test(file))
  .reduce((sum, [, input]) => sum + input.bytesInOutput, 0);
console.log(
  JSON.stringify({ bytes: result.outputFiles[0]?.contents.byteLength ?? 0, skillsPartBytes }),
);
