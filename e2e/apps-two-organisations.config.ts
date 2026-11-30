import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    update: snapshotUpdate(),
    include: [
      "e2e/tests/apps-host-two-organisations.spec.ts",
      "e2e/tests/apps-host-overdue-events.spec.ts",
      "e2e/tests/apps-host-replace-order.spec.ts",
      "e2e/tests/apps-host-skill-replace.spec.ts",
      "e2e/tests/apps-host-icon-refusals.spec.ts",
      "e2e/tests/sdk-account-needs.spec.ts",
    ],
    testTimeout: 120_000,
  },
});
