import { defineConfig } from "vitest/config";

// external: a fallback kept ready, not run in CI: every apps suite in one vitest run, for one quiet machine. Each suite keeps its own config, and groupOrder runs them one after another, as they run one by one, because several measure timing.
const suites = [
  "apps-next",
  "apps-next-many",
  "apps-next-failing",
  "apps-next-page",
  "apps-records",
  "apps-settings-cipher",
  "apps-bumped",
  "apps-job",
  "apps-published",
];

export default defineConfig({
  test: {
    projects: suites.map((name, order) => ({
      extends: `./e2e/${name}.config.ts`,
      test: { name, sequence: { groupOrder: order } },
    })),
  },
});
