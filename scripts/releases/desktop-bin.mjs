#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { flushCompileCache } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { enablePrivateCompileCache } from "./compile-cache.mjs";
import { applyRelease } from "./release-identity.mjs";
import { useBundledGit } from "./runtime-env.mjs";
applyRelease(readFileSync(new URL("./runtime/release.json", import.meta.url), "utf8"));
useBundledGit();
process.env.EXECUTOR_DATA_DIR ??= join(homedir(), ".executor", "v2", "cli");
enablePrivateCompileCache();
await import("./runtime/cli.mjs");
flushCompileCache();
