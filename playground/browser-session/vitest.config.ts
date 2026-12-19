import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "playground/browser-session/core.test.ts",
      "playground/browser-session/live.test.ts",
      "playground/browser-session/managed.test.ts",
    ],
    testTimeout: 120_000,
    retry: 0,
  },
});
