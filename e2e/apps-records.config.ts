import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: ["e2e/tests/apps-host-records.spec.ts", "e2e/tests/apps-next-records.spec.ts"],
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
