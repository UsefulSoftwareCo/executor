import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.connect-assistant",
  title: "Connect an assistant",
  summary:
    "Step-by-step setup for adding Executor to an assistant such as Claude, ChatGPT, Claude Code, Codex, OpenCode, Devin, Grok or Muse, or any MCP client.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Connections", "Connect an assistant", "Choose your assistant"],
      [route("/connections"), http("GET", "/dashboard/api/mcp-installation")],
    ),
    ...hosted(
      ["Sidebar", "Connections", "Connect an assistant", "Choose your assistant"],
      [orgRoute("/connect")],
    ),
  ],
  behaviors: [
    {
      id: "per-assistant-steps",
      outcome: "works",
      observed:
        "Choosing an assistant shows its own setup: an MCP URL to add as a connector, a terminal command, a plugin to install, or a message to send.",
      proof: "Following the steps makes the assistant appear under Connected agents.",
    },
    {
      id: "copy-setup",
      outcome: "works",
      observed:
        "Copy MCP URL, Copy command and Copy assistant setup copy the values the assistant needs.",
      proof: "The copied MCP URL is this server's MCP address.",
    },
    {
      id: "custom-client",
      outcome: "works",
      observed: "Other shows how to add Executor as a custom MCP server over HTTP in any client.",
      proof: "A client configured that way can list Executor's tools.",
    },
    {
      id: "server-not-running",
      outcome: "fails",
      observed:
        "When the local server is not running, the page says to start it with executor or executor service start.",
      proof: "The steps work once the server runs.",
      surfaces: ["local-web"],
    },
  ],
};
