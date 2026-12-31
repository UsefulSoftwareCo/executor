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

export const flagAsks = {
  id: "stdio.flag-asks",
  feature: "connections.stdio",
  surface: "cli",
  title:
    "executor mcp with flags of Executor 1 waits for an answer, though its access token accepts approvals itself",
  instance: "self-host",
  person: "signed-in",
  npmRegistry: "stand-in",
  proves: ["connections.stdio/asks-as-flagged"],
  checkpoints: [],
} as const satisfies Journey;

export const looseSignIn = {
  id: "stdio.loose-sign-in",
  feature: "connections.stdio",
  surface: "cli",
  browser: "self-host-web",
  title:
    "executor mcp with flags of Executor 1 serves nothing with a sign-in whose approvals are Automatic",
  instance: "self-host",
  proves: ["connections.stdio/too-loose-stops"],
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
