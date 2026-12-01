import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: [
      "e2e/tests/apps-next-runtime.spec.ts",
      "e2e/tests/apps-next-uploads.spec.ts",
      "e2e/tests/apps-next-tool-catalog.spec.ts",
    ],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
