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
  id: "apps.source",
  title: "Source",
  summary:
    "Browse an app's working source and its history, clone it with Git, and save new source as commits without deploying.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Source", "Working source, History, Clone"],
      [
        route("/apps/$appId"),
        http("GET", "/api/apps/:app/workspace"),
        http("GET", "/api/apps/:app/workspace/display"),
        http("GET", "/api/apps/:app/history"),
        http("GET", "/api/apps/:app/git"),
        http("GET", "/git/:owner/:repo/info/refs"),
        http("POST", "/git/:owner/:repo/git-upload-pack"),
        http("POST", "/git/:owner/:repo/git-receive-pack"),
      ],
    ),
    ...hosted(
      ["An app", "Source", "Working source, History, Clone"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/workspace"),
        orgApi("GET", "/apps/:app/workspace/display"),
        orgApi("GET", "/apps/:app/history"),
        orgApi("GET", "/apps/:app/git"),
        http("GET", "/git/:owner/:repo/info/refs"),
        http("POST", "/git/:owner/:repo/git-upload-pack"),
        http("POST", "/git/:owner/:repo/git-receive-pack"),
      ],
    ),
    reach(
      "cli",
      ["Run executor apps source, history or git with --app"],
      [cli("executor apps source"), cli("executor apps history"), cli("executor apps git")],
    ),
    reach(
      "cli",
      ["Run executor apps commit --app with --files, --expected and --message"],
      [cli("executor apps commit")],
    ),
    reach(
      "cli",
      ["Configure executor apps credential as Git's credential helper", "git clone, pull and push"],
      [cli("executor apps credential")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/v1/apps/:app/commits"),
        http("GET", "/v1/apps/:app/source"),
        http("GET", "/v1/apps/:app/revisions/:commit"),
        http("GET", "/v1/apps/:app/history"),
        http("GET", "/v1/apps/:app/workspace"),
        http("GET", "/api/apps/:app/authoring"),
        http("GET", "/api/apps/:app/commits/:commit/display/file"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/authoring"),
        orgApi("GET", "/apps/:app/commits/:commit/display/file"),
        orgApi("GET", "/apps/:app/source"),
        orgApi("GET", "/apps/:app/source/display"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "move-provider",
      outcome: "works",
      observed:
        "After a self-host operator moves working source between local Git, GitHub and Cloudflare Artifacts, the same revision and history remain available for edits.",
      proof:
        "Read the working source and history before and after each move, then save an edit without changing the deployed version.",
      surfaces: ["self-host-api"],
    },
    {
      id: "browse-files",
      outcome: "works",
      observed: "Source lists the working source files and shows a chosen file's contents.",
      proof: "The files match what executor apps source prints for the same app.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "history",
      outcome: "works",
      observed: "History lists recent commits with their messages.",
      proof: "A commit saved from the CLI or with Git appears at the top.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "clone-with-git",
      outcome: "works",
      observed:
        "Clone gives a Git URL; with the credential helper configured, git clone, pull and push work against it.",
      proof: "A pushed commit appears in History.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "push-does-not-deploy",
      outcome: "works",
      observed:
        "A git push records a commit in the working source and does not deploy it; the app keeps running the version deployed before the push.",
      proof:
        "After the push Source says the newer commits are not deployed, and the live commit is the one deployed before it.",
      surfaces: ["local-web", "cloud-web", "self-host-web", "cli"],
    },
    {
      id: "commit-without-deploy",
      outcome: "works",
      observed:
        "executor apps commit saves a complete source snapshot as a commit, deletes files missing from it, and does not change the running version.",
      proof: "History shows the new commit while the active version and its tools are unchanged.",
      surfaces: ["cli"],
    },
    {
      id: "stale-commit-refused",
      outcome: "refuses",
      observed: "A commit based on an older commit than the current one is rejected.",
      proof: "History does not gain the rejected commit.",
      surfaces: ["cli"],
    },
    {
      id: "write-source-to-directory",
      outcome: "works",
      observed:
        "executor apps source --out writes every working source file, binary files included, into an empty directory.",
      proof: "The directory holds the same files the Source tab lists.",
      surfaces: ["cli"],
    },
    {
      id: "api-commit",
      outcome: "works",
      observed: "Saving source through the API records a commit without deploying it.",
      proof: "The commit appears in the app's history and the active version is unchanged.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
