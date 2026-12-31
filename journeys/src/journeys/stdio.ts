import type { Journey } from "../contracts/journey.ts";

export const serveHost = {
  id: "stdio.serve-host",
  feature: "connections.stdio",
  surface: "cli",
  title: "executor mcp serves the host's MCP tools over stdio, with the CLI's own key",
  instance: "local",
  proves: ["connections.stdio/serve-host"],
  checkpoints: [],
} as const satisfies Journey;

export const otherVersion = {
  id: "stdio.other-version",
  feature: "connections.stdio",
  surface: "cli",
  title:
    "executor mcp begins its instructions with the launcher's notice about an Executor 1 setup, and says nothing without one",
  instance: "local",
  proves: ["connections.stdio/other-version"],
  checkpoints: [],
} as const satisfies Journey;

export const hostUnreachable = {
  id: "stdio.host-unreachable",
  feature: "connections.stdio",
  surface: "cli",
  title:
    "executor mcp with a host it cannot reach fails with a message instead of serving no tools",
  instance: "local",
  proves: ["connections.stdio/host-unreachable"],
  checkpoints: [],
} as const satisfies Journey;
