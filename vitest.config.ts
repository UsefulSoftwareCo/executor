import { randomInt } from "node:crypto";
import { defineConfig } from "vitest/config";
import { applyOfflineEnvironment } from "./lab/src/contracts/offline.ts";
import {
  authorTestExclude,
  hostedTestInclude,
  testInclude,
  t0FromSeed,
} from "./lab/src/contracts/run.ts";

const supplied = process.env.LAB_SEED;
if (supplied !== undefined && !/^\d+$/.test(supplied))
  throw new Error(`LAB_SEED must be a non-negative integer, got ${JSON.stringify(supplied)}.`);
const seed = supplied === undefined ? randomInt(2 ** 31) : Number(supplied);
const t0 = t0FromSeed(seed);
process.env.LAB_SEED = String(seed);
applyOfflineEnvironment();
process.env.TZ = process.env.LAB_TZ ?? "UTC";
process.env.LANG = process.env.LAB_LANG ?? "C.UTF-8";
process.env.LC_ALL = process.env.LANG;

export default defineConfig({
  test: {
    include: testInclude,
    exclude: ["**/node_modules/**", "**/dist/**", ...hostedTestInclude, ...authorTestExclude],
    pool: "forks",
    isolate: true,
    fileParallelism: true,
    retry: 0,
    allowOnly: false,
    passWithNoTests: false,
    dangerouslyIgnoreUnhandledErrors: false,
    sequence: { shuffle: { files: true, tests: true }, seed },
    testTimeout: 300_000,
    hookTimeout: 300_000,
    teardownTimeout: 300_000,
    provide: { labSeed: seed, labT0: t0 },
    globalSetup: ["lab/src/vitest/global-setup.ts"],
    setupFiles: ["lab/src/vitest/setup.ts"],
    reporters: ["default", "./lab/src/vitest/reporter.ts"],
    experimental: { viteModuleRunner: false, nodeLoader: false, preParse: true },
  },
});
