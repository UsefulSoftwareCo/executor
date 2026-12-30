import { randomInt } from "node:crypto";
import { defineConfig } from "vitest/config";
import { applyOfflineEnvironment } from "./lab/src/contracts/offline.ts";
import { t0FromSeed } from "./lab/src/contracts/run.ts";
import { scaled } from "./lab/src/contracts/time-scale.ts";

const supplied = process.env.LAB_SEED;
if (supplied !== undefined && !/^\d+$/.test(supplied))
  throw new Error(`LAB_SEED must be a non-negative integer, got ${JSON.stringify(supplied)}.`);
const seed = supplied === undefined ? randomInt(2 ** 31) : Number(supplied);
const workers = Number(process.env.JOURNEY_WORKERS ?? "2");
process.env.LAB_SEED = String(seed);
applyOfflineEnvironment();
process.env.TZ = "UTC";
process.env.LANG = "C.UTF-8";
process.env.LC_ALL = "C.UTF-8";
process.stdout.write(
  `journeys: seed ${seed}, ${workers} workers. Replay the order with LAB_SEED=${seed}.\n`,
);

export default defineConfig({
  test: {
    include: ["journeys/test/**/*.journey.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    pool: "forks",
    isolate: true,
    fileParallelism: true,
    maxWorkers: workers,
    retry: 0,
    allowOnly: false,
    passWithNoTests: false,
    dangerouslyIgnoreUnhandledErrors: false,
    sequence: { shuffle: { files: true, tests: true }, seed },
    testTimeout: scaled(600) * 1000,
    hookTimeout: scaled(600) * 1000,
    teardownTimeout: 120_000,
    provide: { labSeed: seed, labT0: t0FromSeed(seed), labTemplate: "" },
    setupFiles: ["lab/src/vitest/setup.ts"],
    globalSetup: ["journeys/src/implementation/hosted-setup.ts"],
    reporters: ["default", "./lab/src/vitest/reporter.ts"],
    experimental: { viteModuleRunner: false, nodeLoader: false, preParse: true },
  },
});
