import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.add-from-mcp-server",
  title: "Create from an MCP server",
  summary: "Turn a remote MCP server into an app by its URL.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Apps", "Add app", "From an MCP server"],
      [route("/apps/add"), http("POST", "/dashboard/api/apps/import")],
    ),
    ...hosted(
      ["Sidebar", "Apps", "Add app", "From an MCP server"],
      [orgRoute("/apps/add"), orgApi("POST", "/apps/import")],
    ),
  ],
  behaviors: [
    {
      id: "create-from-url",
      outcome: "works",
      observed: "Entering a name and the server's URL creates an app for that server.",
      proof:
        "The new app opens, and its Tools tab lists the server's tools once it can sign in to it.",
    },
    {
      id: "invalid-url-refused",
      outcome: "refuses",
      observed: "A URL that is not a usable web address is refused before anything is created.",
      proof: "The Apps page has no new app.",
    },
    {
      id: "server-sign-in",
      outcome: "works",
      observed:
        "When the server needs sign-in, the app asks for an account before it lists tools. HighLevel sign-in skips the nine permissions its consent page rejects during automatic scope discovery. Google Workspace's servers list tools without sign-in but refuse to run them, so their apps ask for a Google account too.",
      proof: "After connecting the account, the Tools tab lists the server's tools.",
    },
  ],
};
