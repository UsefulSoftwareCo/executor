import type { Journey } from "../contracts/journey.ts";

export const steps = {
  id: "connect-assistant.steps",
  feature: "connections.connect-assistant",
  surface: "local-web",
  title: "Each assistant has its own setup steps with this server's MCP URL",
  instance: "local",
  proves: [
    "connections.connect-assistant/per-assistant-steps",
    "connections.connect-assistant/custom-client",
  ],
  checkpoints: [
    {
      id: "connector",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Claude is set up as a connector with this server's MCP URL",
    },
    {
      id: "command",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Claude Code is set up with a terminal command",
    },
    {
      id: "other",
      behavior: "connections.connect-assistant/custom-client",
      caption: "Other shows how to add Executor as a custom MCP server",
    },
    {
      id: "muse",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Muse's setup asks for a Custom Connector with this server's MCP URL",
    },
  ],
} as const satisfies Journey;

export const copySetup = {
  id: "connect-assistant.copy-setup",
  feature: "connections.connect-assistant",
  surface: "local-web",
  title:
    "Copy MCP URL and Copy assistant setup copy this server's MCP URL and Claude Code's command",
  instance: "local",
  proves: ["connections.connect-assistant/copy-setup"],
  checkpoints: [
    {
      id: "copy-buttons",
      behavior: "connections.connect-assistant/copy-setup",
      caption: "Claude's steps offer the MCP URL with a Copy button",
    },
    {
      id: "command",
      behavior: "connections.connect-assistant/copy-setup",
      caption: "Claude Code's command has its own Copy assistant setup button",
    },
  ],
} as const satisfies Journey;
