import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: ["e2e/tests/apps-next-failing-job.spec.ts"],
    testTimeout: 1_200_000,
    hookTimeout: 120_000,
  },
});
