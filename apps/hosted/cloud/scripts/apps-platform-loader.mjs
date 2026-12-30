import { register } from "node:module";

if (process.env.EXECUTOR_APPS_PLATFORM === "true")
  register("../../../../packages/apps-host/scripts/esbuild-in-node-hooks.mjs", import.meta.url);
