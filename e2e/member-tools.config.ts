import { defineConfig } from "vitest/config";
import { snapshotUpdate } from "./snapshot-updates.ts";

export default defineConfig({
  test: {
    globalSetup: ["e2e/apps-next-install.ts"],
    update: snapshotUpdate(),
    include: ["e2e/tests/member-mcp-upstream.spec.ts", "e2e/tests/remote-mcp-proxy.spec.ts"],
    testTimeout: 60_000,
  },
});
