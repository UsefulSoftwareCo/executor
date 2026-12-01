import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: [
      "e2e/tests/apps-next-page-library.spec.ts",
      "e2e/tests/apps-host-rate-limit.spec.ts",
      "e2e/tests/apps-host-host-only-cookies.spec.ts",
      "e2e/tests/apps-host-code-size.spec.ts",
      "e2e/tests/apps-host-machine-bindings.spec.ts",
      "e2e/tests/cloud-apps-accounts-rpc.spec.ts",
      "e2e/tests/cloud-apps-host-unavailable.spec.ts",
      "e2e/tests/cloud-apps-dashboard-scope.spec.ts",
      "e2e/tests/cloud-apps-dashboard-organisations.spec.ts",
    ],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
