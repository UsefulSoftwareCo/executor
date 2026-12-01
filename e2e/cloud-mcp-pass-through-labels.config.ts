import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    update: snapshotUpdate(),
    include: ["e2e/tests/cloud-mcp-pass-through-labels.spec.ts"],
    testTimeout: 60_000,
  },
});
