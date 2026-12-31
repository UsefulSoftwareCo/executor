import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const releaseDefine = {
  "process.env.EXECUTOR_DESKTOP_DEV": '"0"',
  "process.env.EXECUTOR_DESKTOP_SYSTEM_DIALOGS": "undefined",
  "process.env.EXECUTOR_DESKTOP_SPELLCHECK": "undefined",
};

export async function buildDesktop({
  release = false,
  outdir,
}: { readonly release?: boolean; readonly outdir?: string } = {}) {
  const desktop = fileURLToPath(new URL("..", import.meta.url));
  const out = outdir ?? `${desktop}/dist`;
  await build({
    entryPoints: {
      main: `${desktop}/src/main.ts`,
      starter: `${desktop}/src/starter.ts`,
      "preload-host": `${desktop}/src/preload-host.ts`,
      "preload-app": `${desktop}/src/preload-app.ts`,
      "preload-menu": `${desktop}/src/preload-menu.ts`,
    },
    outdir: out,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    external: ["electron"],
    loader: { ".png": "dataurl" },
    sourcemap: true,
    define: release ? releaseDefine : {},
  });
  if (process.platform === "darwin")
    execFileSync("clang", [
      "-arch",
      "arm64",
      "-arch",
      "x86_64",
      "-mmacosx-version-min=11.0",
      "-Os",
      "-Wall",
      "-Werror",
      "-framework",
      "CoreFoundation",
      "-o",
      `${out}/launcher-stub`,
      `${desktop}/assets/launcher-stub.c`,
    ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await buildDesktop({ release: process.argv.includes("--release") });
