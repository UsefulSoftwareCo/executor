import type { Feature } from "../../contracts/feature.ts";
import {
  cli,
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
  tool,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "skills.read-skills",
  title: "Skills",
  summary:
    "Read the instructions that apps ship for agents, starting with the Executor app's entry skill.",
  reaches: [
    reach(
      "mcp",
      ["Use the skills tool, starting with app executor and name executor"],
      [tool("skills")],
    ),
    reach("cli", ["Run executor skills with --app and --name"], [cli("executor skills")]),
    reach(
      "local-web",
      ["An app", "Skills", "A skill"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/skills"),
        http("GET", "/dashboard/api/apps/:app/skills/:name"),
        http("GET", "/dashboard/api/apps/:app/skill-bundle"),
      ],
    ),
    ...hosted(
      ["An app", "Skills", "A skill"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/skills"),
        orgApi("GET", "/apps/:app/skills/:name"),
        orgApi("GET", "/apps/:app/skill-bundle"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/apps/:app/skills"),
        http("GET", "/v1/apps/:app/skills/:name"),
        http("GET", "/v1/apps/:app/skill-bundle"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/skills"),
        orgApi("GET", "/apps/:app/skills/:name"),
        orgApi("GET", "/apps/:app/skill-bundle"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "list-skills",
      outcome: "works",
      observed:
        "Listing skills with no app returns every visible skill; with an app, that app's skills.",
      proof:
        "A skill shown on an app's Skills tab is in the list for that app. When MCP skills/list requests overlap, each caller sees their own skills.",
      surfaces: ["mcp", "cli", "local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "read-skill",
      outcome: "works",
      observed:
        "Reading a skill returns its instructions, and its version and revision for reading its other files.",
      proof:
        "Reading a listed file with that version and revision returns the same copy each time.",
      surfaces: ["mcp", "cli", "local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "local-catalog-instructions",
      outcome: "works",
      observed:
        "Local MCP instructions direct agents to the dashboard for catalog apps, and to add a remote MCP server themselves, with a connection link when it needs a key.",
      proof:
        "The entry skill and server instructions name the Local menu, keep the catalog and import tools to Cloud and Self-host, and tell the agent to deploy a small app for a remote MCP server.",
      surfaces: ["mcp"],
    },
    {
      id: "copy-prompt",
      outcome: "works",
      observed: "Copy prompt on a skill copies a prompt that points an agent at it.",
      proof: "The copied prompt names the app and the skill.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "not-deployed",
      outcome: "refuses",
      observed:
        "An app that has not been deployed says that its skills are available after the owner deploys it.",
      proof: "No skill is listed for that app.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "unknown-skill",
      outcome: "refuses",
      observed: "Reading a skill or file that does not exist says it is unavailable.",
      proof: "No other skill's text is returned.",
      surfaces: ["mcp", "cli", "local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-read",
      outcome: "works",
      observed:
        "The API lists an app's skills and reads linked files in dynamic catalogs up to 20 MB of text.",
      proof:
        "The bundle matches the packaged files and the last link in a large dynamic catalog returns its exact text.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
