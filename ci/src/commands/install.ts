import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

if (process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h")) {
  process.stdout.write(
    "bun run ci install\n\nRun bun install --frozen-lockfile in the repository and in packages/apps-next, which has its own\nlockfile outside the workspaces, trying again up to three times only when it fails on a known\nnetwork error or makes no result within 20 s, and never on any other failure. dugite's git archive is\nkept in the Bun package cache, so an install from a complete cache makes no request. Loads with no\ninstalled package.\n",
  );
  process.exit(0);
}

const transient = [
  /ConnectionRefused/u,
  /ConnectionClosed/u,
  /ECONNRESET/u,
  /ETIMEDOUT/u,
  /EAI_AGAIN/u,
  /ENOTFOUND/u,
  /socket hang up/u,
  /\b(?:429|500|502|503|504)\b/u,
];
const attempts = 3;
const attemptMs = 20_000;
const bunCache = process.env.BUN_INSTALL_CACHE_DIR ?? join(homedir(), ".bun", "install", "cache");
const dugiteCache = process.env.DUGITE_CACHE_DIR ?? join(bunCache, "dugite");

const started = performance.now();
const install = (directory: string) => {
  for (let attempt = 1; ; attempt++) {
    const result = spawnSync("bun", ["install", "--frozen-lockfile", "--cwd", directory], {
      encoding: "utf8",
      timeout: attemptMs,
      killSignal: "SIGKILL",
      env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "1", DUGITE_CACHE_DIR: dugiteCache },
    });
    process.stdout.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    if (result.status === 0) break;
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    const stalled = result.signal === "SIGKILL";
    const matched = stalled
      ? new RegExp(`no result within ${attemptMs / 1000} s`, "u")
      : transient.find((pattern) => pattern.test(output));
    if (matched === undefined || attempt >= attempts) {
      process.stderr.write(
        matched === undefined
          ? "install: bun install failed with an error that is not a known network error; not retrying.\n"
          : `install: bun install failed ${attempts} times on network errors; giving up.\n`,
      );
      process.exit(result.status ?? 1);
    }
    process.stderr.write(
      `install: transient network error (${matched.source}); trying again, attempt ${attempt + 1} of ${attempts}.\n`,
    );
  }
};
install(".");
if (existsSync("packages/apps-next/bun.lock")) install("packages/apps-next");
process.stdout.write(`install: done in ${((performance.now() - started) / 1000).toFixed(1)} s\n`);
