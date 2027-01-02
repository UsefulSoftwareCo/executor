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
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.create-app",
  title: "Create from scratch",
  summary:
    "Describe an app and have your agent build it, or create one from source files, on the framework version the host runs.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Apps", "Add app", "From scratch", "Send this to your agent"],
      [route("/apps/add"), http("POST", "/api/apps"), http("GET", "/api/framework/release")],
    ),
    ...hosted(
      ["Sidebar", "Apps", "Add app", "From scratch", "Send this to your agent"],
      [orgRoute("/apps/add"), orgApi("POST", "/apps"), orgApi("GET", "/framework/release")],
    ),
    reach(
      "cli",
      ["Run executor apps framework", "Run executor apps create --name with --files"],
      [cli("executor apps framework"), cli("executor apps create")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/apps"),
        http("GET", "/api/framework/describe"),
        http("GET", "/api/framework/search"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/framework/describe"), orgApi("GET", "/framework/search")],
    ),
  ],
  behaviors: [
    {
      id: "prompt-for-agent",
      outcome: "works",
      observed:
        "From scratch turns a description of the app into a prompt to paste into an agent connected to Executor.",
      proof: "The copied prompt contains the description.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "create-from-files",
      outcome: "works",
      observed:
        "executor apps create saves the source files as a new, undeployed app and prints it with its id; saving does not run it.",
      proof:
        "The app appears on the Apps page with Not deployed, and executor apps source prints the same files.",
      surfaces: ["cli"],
    },
    {
      id: "framework-version",
      outcome: "works",
      observed: "executor apps framework prints the exact apps framework version the host runs.",
      proof: "An app whose package declares that version deploys on the host.",
      surfaces: ["cli"],
    },
    {
      id: "invalid-source-refused",
      outcome: "refuses",
      observed:
        "Source without a root entry file and a package declaring the framework is refused with what is missing.",
      proof: "No app is created.",
      surfaces: ["cli"],
    },
    {
      id: "api-create",
      outcome: "works",
      observed:
        "Creating an app through the API from source files works, and the framework reference endpoints answer what the app code may use.",
      proof: "The new app appears on the Apps page.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "damaged-file-refused",
      outcome: "refuses",
      observed:
        "Source with a file marked base64 that is cut short, or holds characters base64 does not use, is refused with the file's name.",
      proof: "No app is created.",
      surfaces: ["local-api"],
    },
  ],
};
