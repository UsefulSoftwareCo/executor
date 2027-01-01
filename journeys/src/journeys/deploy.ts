import type { Journey } from "../contracts/journey.ts";

export const cliFiles = {
  id: "deploy.cli-files",
  feature: "apps.deploy",
  surface: "cli",
  title: "executor apps deploy --files saves the directory as a commit and makes it active",
  instance: "local",
  proves: ["apps.deploy/deploy-files-from-cli", "apps.deploy/format-is-said"],
  checkpoints: [],
} as const satisfies Journey;

export const cliLatest = {
  id: "deploy.cli-latest",
  feature: "apps.deploy",
  surface: "cli",
  title: "executor apps deploy --commit builds a saved commit and makes it active",
  instance: "local",
  proves: ["apps.deploy/deploy-latest"],
  checkpoints: [],
} as const satisfies Journey;

export const cliFailed = {
  id: "deploy.cli-failed",
  feature: "apps.deploy",
  surface: "cli",
  title: "A failed build reports its stage, file and line, and the active version keeps working",
  instance: "local",
  proves: ["apps.deploy/failed-build-keeps-version"],
  checkpoints: [],
} as const satisfies Journey;

export const webLatest = {
  id: "deploy.web-latest",
  feature: "apps.deploy",
  surface: "local-web",
  title: "Source says Not deployed after a commit, and Deploy latest makes it the active version",
  instance: "local",
  proves: ["apps.deploy/not-deployed-marker", "apps.deploy/deploy-latest"],
  checkpoints: [
    {
      id: "not-deployed",
      behavior: "apps.deploy/not-deployed-marker",
      caption: "A newer commit than the active version shows Not deployed",
    },
    {
      id: "deployed",
      behavior: "apps.deploy/not-deployed-marker",
      caption: "After Deploy latest the marker is gone",
    },
    {
      id: "versions",
      behavior: "apps.deploy/deploy-latest",
      caption: "Versions lists the new version as active",
    },
  ],
} as const satisfies Journey;
