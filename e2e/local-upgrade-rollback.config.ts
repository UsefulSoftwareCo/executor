import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";
export default defineConfig({
  test: {
    update: snapshotUpdate(),
    include: ["e2e/tests/local-upgrade-rollback.spec.ts"],
    testTimeout: 3_600_000,
  },
});
