import type { Journey } from "../contracts/journey.ts";

export const start = {
  id: "background-server.start",
  feature: "local.background-server",
  surface: "cli",
  title: "executor service start starts the background server and status prints it",
  instance: "service",
  proves: ["local.background-server/start-prints-url"],
  checkpoints: [],
} as const satisfies Journey;

export const stop = {
  id: "background-server.stop",
  feature: "local.background-server",
  surface: "cli",
  title: "executor service stop stops the background server and restart starts it again",
  instance: "service",
  proves: ["local.background-server/stop-and-restart"],
  checkpoints: [],
} as const satisfies Journey;

export const settings = {
  id: "background-server.settings",
  feature: "local.background-server",
  surface: "cli",
  title: "Changing the port setting stops the server, and the next start listens on it",
  instance: "service",
  proves: ["local.background-server/setting-change-restarts"],
  checkpoints: [],
} as const satisfies Journey;

export const invalidSetting = {
  id: "background-server.invalid-setting",
  feature: "local.background-server",
  surface: "cli",
  title: "An unknown setting or an invalid value is refused and changes nothing",
  instance: "service",
  proves: ["local.background-server/invalid-setting-is-refused"],
  checkpoints: [],
} as const satisfies Journey;

export const foreground = {
  id: "background-server.foreground",
  feature: "local.background-server",
  surface: "cli",
  title: "executor serve serves the dashboard and MCP until it is stopped",
  instance: "service",
  proves: ["local.background-server/serve-in-foreground"],
  checkpoints: [],
} as const satisfies Journey;
