import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: ["e2e/tests/apps-next-many.spec.ts"],
    testTimeout: 600_000,
    hookTimeout: 180_000,
  },
});
