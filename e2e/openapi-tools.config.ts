import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: ["e2e/tests/openapi-tools.spec.ts", "e2e/tests/openapi-compile-equivalence.spec.ts"],
    testTimeout: 60_000,
  },
});
