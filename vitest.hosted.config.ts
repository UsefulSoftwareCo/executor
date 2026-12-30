import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";
import { hostedTestInclude } from "./lab/src/contracts/run.ts";

const shared = {
  ...base.test,
  include: hostedTestInclude,
  exclude: ["**/node_modules/**", "**/dist/**"],
  globalSetup: [],
};

const project = (name: "cloud" | "self-host", setup: string) => ({
  test: {
    ...shared,
    name,
    globalSetup: [setup],
  },
});

export default defineConfig({
  test: {
    ...shared,
    projects: [
      project("cloud", "lab/src/vitest/cloud-setup.ts"),
      project("self-host", "lab/src/vitest/self-host-setup.ts"),
    ],
  },
});
