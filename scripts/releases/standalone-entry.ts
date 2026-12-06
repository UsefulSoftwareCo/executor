import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyRelease } from "./release-identity.mjs";

declare const __executorRoot: string;

applyRelease(readFileSync(join(__executorRoot, "runtime", "release.json"), "utf8"));
process.env.EXECUTOR_GIT_DIRECTORY = join(__executorRoot, "runtime", "git");
process.env.EXECUTOR_DATA_DIR ??= join(homedir(), ".executor", "v2", "cli");
process.env.EXECUTOR_LAUNCHER ??= process.execPath;
await import("../../apps/local/server/src/bin.ts");
