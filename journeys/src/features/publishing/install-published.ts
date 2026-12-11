import type { Feature } from "../../contracts/feature.ts";
import { cli, http, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "publishing.install-published",
  title: "Install a published app",
  summary:
    "Install a published app as a new, independently owned app with its own source history, accounts and data.",
  reaches: [
    reach("cli", ["Run executor apps catalog"], [cli("executor apps catalog")]),
    reach(
      "cli",
      ["Run executor apps install --package with --commit and --name"],
      [cli("executor apps install")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/registry/apps"),
        http("GET", "/v1/registry/source"),
        http("GET", "/v1/registry/file"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "list-published",
      outcome: "works",
      observed: "executor apps catalog lists the published apps available to install.",
      proof: "A newly published app appears in the list.",
      surfaces: ["cli"],
    },
    {
      id: "install",
      outcome: "works",
      observed: "executor apps install copies the listing's source into a new app and deploys it.",
      proof:
        "The new app appears on the Apps page with its own history, and no accounts are linked.",
      surfaces: ["cli"],
    },
    {
      id: "upstream-changes-do-not-follow",
      outcome: "works",
      observed: "Republishing the listing does not change apps already installed from it.",
      proof: "The installed app's active version is unchanged after the listing changes.",
      surfaces: ["cli"],
    },
    {
      id: "unknown-package",
      outcome: "refuses",
      observed:
        "Installing a package or commit that is not published is refused with an error naming it.",
      proof: "No app is created.",
      surfaces: ["cli"],
    },
    {
      id: "api-registry",
      outcome: "works",
      observed: "The registry endpoints list published apps and return their published source.",
      proof: "The source matches the listing in the app directory.",
      surfaces: ["local-api"],
    },
  ],
};
