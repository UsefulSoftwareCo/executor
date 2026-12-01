import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    update: snapshotUpdate(),
    include: [
      "e2e/tests/apps-host-r2-stores.spec.ts",
      "e2e/tests/apps-host-r2-files.spec.ts",
      "e2e/tests/apps-host-disk-files.spec.ts",
      "e2e/tests/apps-host-page-staging.spec.ts",
      "e2e/tests/cloud-apps-format-memo.spec.ts",
    ],
    testTimeout: 60_000,
  },
});
