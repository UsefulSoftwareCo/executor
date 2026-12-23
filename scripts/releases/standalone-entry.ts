import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyRelease } from "./release-identity.mjs";

declare const __executorRoot: string;

// external: A compiled Bun executable starts here even when forked with a script argument.
if (process.send && process.argv[2] === "--executor-browser-peer") {
  await import(pathToFileURL(join(__executorRoot, "runtime", "browser-peer.mjs")).href);
} else {
  applyRelease(readFileSync(join(__executorRoot, "runtime", "release.json"), "utf8"));
  process.env.EXECUTOR_GIT_DIRECTORY = join(__executorRoot, "runtime", "git");
  process.env.EXECUTOR_DATA_DIR ??= join(homedir(), ".executor", "v2", "cli");
  process.env.EXECUTOR_LAUNCHER ??= process.execPath;
  await import("../../apps/local/server/src/bin.ts");
}
