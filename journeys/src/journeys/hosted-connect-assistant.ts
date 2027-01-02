import { onBoth } from "./hosted-pair.ts";

export const steps = onBoth({
  prefix: "hosted-connect-assistant",
  name: "steps",
  feature: "connections.connect-assistant",
  title: (product) => `On ${product}, each assistant shows its own setup, and Other any MCP client`,
  proves: [
    "connections.connect-assistant/per-assistant-steps",
    "connections.connect-assistant/custom-client",
  ],
  checkpoints: [
    {
      id: "connector",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Claude's setup gives this server's MCP URL to add as a connector",
    },
    {
      id: "command",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Claude Code's setup gives a terminal command",
    },
    {
      id: "other",
      behavior: "connections.connect-assistant/custom-client",
      caption: "Other shows how to add Executor as a custom MCP server over HTTP",
    },
    {
      id: "muse",
      behavior: "connections.connect-assistant/per-assistant-steps",
      caption: "Muse's setup asks for a Custom Connector with this server's MCP URL",
    },
  ],
});

export const copy = onBoth({
  prefix: "hosted-connect-assistant",
  name: "copy",
  feature: "connections.connect-assistant",
  title: (product) =>
    `On ${product}, Copy MCP URL and Copy assistant setup copy what the assistant needs`,
  proves: ["connections.connect-assistant/copy-setup"],
  checkpoints: [
    {
      id: "copy-buttons",
      behavior: "connections.connect-assistant/copy-setup",
      caption: "Claude's steps offer this server's MCP URL with a Copy button",
    },
    {
      id: "command",
      behavior: "connections.connect-assistant/copy-setup",
      caption: "Claude Code's command has its own Copy assistant setup button",
    },
  ],
});
