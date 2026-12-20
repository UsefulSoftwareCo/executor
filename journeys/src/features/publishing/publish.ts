import type { Feature } from "../../contracts/feature.ts";
import {
  cli,
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "publishing.publish",
  title: "Publish",
  summary:
    "Publish one commit of an app as a public listing under the organization's publishing scope, see your listings, and unpublish them.",
  reaches: [
    ...hosted(
      ["An app", "Publish", "Review the files to publish", "Publish"],
      [
        orgRoute("/apps/$appId"),
        orgApi("POST", "/apps/:app/publication"),
        orgApi("GET", "/app-publications/published"),
      ],
    ),
    reach("cli", ["Run executor apps publish --app with --commit"], [cli("executor apps publish")]),
    reach("cli", ["Run executor apps published"], [cli("executor apps published")]),
    reach("cli", ["Run executor apps unpublish --package"], [cli("executor apps unpublish")]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/publications"),
        http("GET", "/v1/publications/status"),
        http("POST", "/v1/apps/:app/publication-preview"),
        http("POST", "/v1/apps/:app/publications"),
        http("POST", "/v1/publications/removals"),
        http("GET", "/api/app-publications"),
        http("GET", "/api/app-publications/published"),
        http("POST", "/api/app-publications/unpublish"),
        http("POST", "/api/apps/:app/publication"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/app-publications"), orgApi("POST", "/app-publications/unpublish")],
    ),
  ],
  behaviors: [
    {
      id: "publish-commit",
      outcome: "works",
      observed:
        "Publishing a commit creates or updates the listing named by its package name, shown as Your app's listing.",
      proof: "executor apps published lists the package, and the public app directory shows it.",
      surfaces: ["cloud-web", "self-host-web", "cli"],
    },
    {
      id: "listing-preview",
      outcome: "works",
      observed:
        "Before publishing, Publish previews the app's Explore listing (icon, title, publisher, version and description), lists whether it has an icon, description, README, screenshots, and skills and, for an Apps v2 app with a page, an interactive preview, and offers a prompt that asks your agent to fill in what is missing.",
      proof:
        "The preview and the list match the app's saved files, and Copy prompt copies a prompt naming the missing parts and the app-publishing skill.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "reopen-shows-latest-files",
      outcome: "works",
      observed:
        "Opening Publish again after the app's saved files change, such as after your agent adds the package name, shows the updated listing without reloading the page.",
      proof: "The reopened listing matches the app's newest saved files.",
      surfaces: ["cloud-web"],
    },
    {
      id: "fix-before-publishing",
      outcome: "refuses",
      observed:
        "An app that cannot be published yet says what to fix, such as Add a package name, Use a valid public name or Reduce the package size. When an Explore skill listing exceeds a size limit, Publish shows the file or metadata budget to fix.",
      proof: "No listing is created or changed.",
      surfaces: ["cloud-web", "self-host-web", "cli"],
    },
    {
      id: "name-in-another-scope",
      outcome: "refuses",
      observed:
        "A package name outside the organization's publishing scope asks you to update the scope or choose another name.",
      proof: "No listing is created under another organization's scope.",
      surfaces: ["cloud-web", "self-host-web", "cli"],
    },
    {
      id: "only-admins-publish",
      outcome: "refuses",
      observed:
        "Members who are not owners or admins are told that only organization owners and admins can publish apps.",
      proof: "The Publish button is disabled for them.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "listing-icon",
      outcome: "works",
      observed:
        "A listing shows the icon its app's code declares, also when the published commit only renamed, described or titled the app and was never deployed, as after Rename and continue.",
      proof:
        "The registry serves that icon for the published commit, and its preview card draws it.",
      surfaces: ["cloud-web"],
    },
    {
      id: "unpublish",
      outcome: "works",
      observed: "executor apps unpublish removes a listing; installed copies keep working.",
      proof: "The listing is gone from the directory, and an app installed from it still runs.",
      surfaces: ["cli"],
    },
    {
      id: "api-publish",
      outcome: "works",
      observed: "The API previews and publishes a commit, lists your listings, and removes one.",
      proof: "A published commit appears in the app directory.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
