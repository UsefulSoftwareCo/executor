import type { Feature } from "../../contracts/feature.ts";
import {
  cli,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.deploy",
  title: "Deploy and versions",
  summary:
    "Build a saved commit into a new version and make it the app's active version, see past versions, and switch back to one.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Source", "Deploy latest"],
      [route("/apps/$appId"), http("POST", "/api/apps/:app/deploy")],
    ),
    reach(
      "local-web",
      ["An app", "Versions"],
      [route("/apps/$appId"), http("GET", "/dashboard/api/apps/:app")],
    ),
    reach(
      "cloud-web",
      ["An app", "Source", "Deploy latest"],
      [orgRoute("/apps/$appId"), orgApi("POST", "/apps/:app/deploy")],
    ),
    reach(
      "self-host-web",
      ["An app", "Source", "Deploy latest"],
      [orgRoute("/apps/$appId"), orgApi("POST", "/apps/:app/deploy")],
    ),
    reach(
      "cloud-web",
      ["An app", "Versions", "Activate version"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/versions"),
        orgApi("POST", "/apps/:app/activate"),
      ],
    ),
    reach(
      "self-host-web",
      ["An app", "Versions", "Activate version"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/versions"),
        orgApi("POST", "/apps/:app/activate"),
      ],
    ),
    reach(
      "cli",
      ["Run executor apps deploy --app with --commit, or with --files and --message"],
      [cli("executor apps deploy")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/apps/deploy"),
        http("POST", "/v1/apps/:app/activate"),
        http("GET", "/v1/apps/:app/deployment"),
        http("GET", "/v1/apps/:app/deployments"),
        http("GET", "/v1/apps/:app/version"),
        http("GET", "/v1/apps/:app/versions"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/versions"),
        orgApi("POST", "/apps/:app/activate"),
        orgApi("POST", "/apps/deploy"),
        orgApi("GET", "/apps/:app/deployments"),
        orgApi("GET", "/apps/:app/deployments/:version/display/file"),
        orgApi("GET", "/apps/:app/versions/:version/display/file"),
      ],
    ),
    reach(
      "local-web",
      ["An app", "Versions", "A version"],
      [
        http("GET", "/dashboard/api/apps/:app/versions/:version"),
        http("GET", "/dashboard/api/apps/:app/versions/:version/display"),
        http("GET", "/dashboard/api/apps/:app/versions/:version/display/file"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "deploy-latest",
      outcome: "works",
      observed: "Deploy latest builds the newest saved commit and makes it the active version.",
      proof: "Versions lists the new version as active, and the Tools tab reflects the new code.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "deploy-files-from-cli",
      outcome: "works",
      observed:
        "executor apps deploy --files saves a source directory on top of the working source and deploys it.",
      proof:
        "History shows a commit with the given message, and that commit is the active version.",
      surfaces: ["cli"],
    },
    {
      id: "failed-build-keeps-version",
      outcome: "fails",
      observed: "A build that fails reports the failing stage, file and line.",
      proof: "The previously active version stays active and its tools keep working.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "unanswered-command-checked-first",
      outcome: "fails",
      observed:
        "When the host cannot be reached for a deploy, copy or install, or answers with a server error, a 404 or a 413 that carries no error Executor knows, the command line says to check what the command did before running it again. It does not say to retry.",
      proof:
        "The same text appears when deploy --files has already built the app's page on this computer.",
      surfaces: ["cli"],
    },
    {
      id: "failed-install-says-why",
      outcome: "fails",
      observed:
        "When a package cannot be downloaded, the deploy says which one and why. If the connection failed, it says to check that Executor can reach the npm registry.",
      proof: "A package the server answers with an error is reported with that answer instead.",
      surfaces: ["local-api"],
    },
    {
      id: "activate-older-version",
      outcome: "works",
      observed:
        "Activate version on an older version makes it the running code; stored app data is kept.",
      proof: "Versions marks that version active, and the app's data is unchanged.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "activate-after-another-deploy",
      outcome: "refuses",
      observed:
        "When another version became active while the Activate version dialog was open, the activation is refused. Closing the dialog shows the versions as they are now.",
      proof: "Versions lists the version that became active meanwhile, without a page reload.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "not-deployed-marker",
      outcome: "works",
      observed:
        "When the working source has commits newer than the active version, Source says Not deployed.",
      proof: "After Deploy latest the marker is gone.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "package-conditions",
      outcome: "works",
      observed:
        "An app can import the same package in a tool and its UI. The tool gets the Worker export and the UI gets the browser export.",
      proof:
        "The app deploys with browser-only imports in the UI and the tool returns the values from the Worker and default exports.",
      surfaces: ["local-api"],
    },
    {
      id: "package-imports",
      outcome: "works",
      observed:
        "An app and its npm packages can use # imports from package.json in a tool and its UI. The tool gets the Worker target and the UI gets the browser target.",
      proof:
        "The app deploys with the package imported by its UI, and the tool returns values from its own mapped file and from the package's Worker target.",
      surfaces: ["local-api"],
    },
    {
      id: "effect-schema",
      outcome: "works",
      observed: "An app can import apps/effect to use an Effect Schema as a tool input.",
      proof: "The app deploys and the tool returns a greeting using the decoded name.",
      surfaces: ["local-api"],
    },
    {
      id: "wrong-format-version",
      outcome: "refuses",
      observed:
        "A source whose package.json declares the apps release of the other app format is refused with both facts: the version it declares and the format its code is written for.",
      proof:
        "The answer names the version to declare, and the same source deploys once package.json declares it.",
      surfaces: ["local-api"],
    },
    {
      id: "failed-build-changed-nothing",
      outcome: "refuses",
      observed:
        "When a deploy is refused or its build fails, the answer names the error and says that this deploy created and changed nothing, so the corrected source can be deployed at once. If the app exists without a version, it names the app to deploy to. The command line, which saves the files first, says that they were saved and no version was deployed.",
      proof:
        "The apps and their versions are the same as before, and the corrected source deploys to the same app.",
      surfaces: ["local-api"],
    },
    {
      id: "failed-migration-may-have-changed",
      outcome: "refuses",
      observed:
        "When a deploy fails in the app's migrations, or its answer never arrives, the answer still warns that it may have changed data and is not to be repeated automatically.",
      proof:
        "The answer to a failed migration carries that warning and does not say that nothing changed.",
      surfaces: ["local-api"],
    },
    {
      id: "files-not-saved-is-said",
      outcome: "works",
      observed:
        "Deploying files that differ from the app's saved source works, and the answer starts with a warning that they are not saved and the call that saves them.",
      proof: "After that call the same deploy answers without the warning.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "format-is-said",
      outcome: "works",
      observed:
        "The answer to a deploy says which app format was built, as a short sentence and a name.",
      proof: "The answer names the format the deploy built, whichever call deployed it.",
      surfaces: ["cli", "local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "left-out-changes-are-named",
      outcome: "works",
      observed:
        "Deploying a version without the changes an earlier deploy ran and never saved works, and the answer starts with the files concerned and the call that reads the earlier version.",
      proof:
        "That call answers the earlier files, and a version with both changes deploys without that warning.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "unreadable-skill-is-named",
      outcome: "works",
      observed:
        "Deploying an app with a skill file that cannot be read works, and the answer has a warning that names the file and the reason.",
      proof:
        "The app's tools and its other skills work; with the file fixed, the app deploys without the warning and serves that skill too.",
      surfaces: ["local-api"],
    },
    {
      id: "api-deploy",
      outcome: "works",
      observed:
        "Deploying through the API builds the source into a new version and makes it active.",
      proof: "The app's active version is the new one.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
