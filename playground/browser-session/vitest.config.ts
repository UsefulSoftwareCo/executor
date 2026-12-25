import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["playground/browser-session/*.test.ts"],
    testTimeout: 120_000,
    retry: 0,
  },
});
