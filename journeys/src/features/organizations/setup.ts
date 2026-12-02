import type { Feature } from "../../contracts/feature.ts";
import { hosted, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.setup",
  title: "Set up your organization",
  summary:
    "A first-run guide for a new organization: connect your assistant, connect your accounts, and send a first prompt.",
  reaches: [
    reach(
      "cloud-web",
      ["After creating a team", "Setup"],
      [orgRoute("/setup"), orgApi("GET", "/setup"), orgApi("GET", "/setup/gate")],
    ),
    ...hosted(
      ["Setup", "Connect your assistant", "Add the MCP server", "Send your first prompt"],
      [orgRoute("/setup/assistant"), orgApi("GET", "/mcp-connections")],
    ),
    ...hosted(
      ["Setup", "Next: connect accounts", "Connect your accounts"],
      [orgRoute("/setup/accounts"), orgApi("GET", "/inventory")],
    ),
    reach(
      "self-host-web",
      ["After setting up Executor", "Setup"],
      [route("/org/$organizationSlug/setup")],
    ),
  ],
  behaviors: [
    {
      id: "assistant-connected",
      outcome: "works",
      observed:
        "After the assistant adds the MCP server, the page says Executor is connected and offers the first prompt to send.",
      proof: "The connection appears on the Connections page.",
    },
    {
      id: "connect-accounts-per-app",
      outcome: "works",
      observed:
        "Connect your accounts lists the organization's apps with the accounts each one needs.",
      proof:
        "An account connected here appears on the Accounts page and on the app's Accounts tab.",
    },
    {
      id: "connection-check-fails",
      outcome: "fails",
      observed:
        "When the connection cannot be checked, the page says Couldn't check the connection and offers Try again.",
      proof: "The setup step stays open until the check succeeds.",
    },
    {
      id: "open-dashboard",
      outcome: "works",
      observed: "Open dashboard leaves the guide for the organization's Apps page.",
      proof: "The Apps page of the new organization loads.",
    },
  ],
};
