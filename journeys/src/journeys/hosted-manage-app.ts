import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-manage-app";

export const nameTaken = onBoth({
  prefix,
  name: "name-taken",
  feature: "apps.rename-app",
  title: (product) => `Renaming an app on ${product} to another app's name is refused`,
  proves: ["apps.rename-app/name-taken"],
  checkpoints: [
    {
      id: "refused",
      behavior: "apps.rename-app/name-taken",
      caption: "A name another app uses is refused",
    },
    {
      id: "kept",
      behavior: "apps.rename-app/name-taken",
      caption: "After a reload the app keeps its name",
    },
  ],
});

export const copy = onBoth({
  prefix,
  name: "copy",
  selfHostBuildsApps: true,
  feature: "apps.copy-app",
  title: (product) => `Make a copy of an app on ${product}, and change the copy alone`,
  proves: ["apps.copy-app/copy", "apps.copy-app/independent-history"],
  checkpoints: [
    {
      id: "copied",
      behavior: "apps.copy-app/copy",
      caption: "Make a copy creates a new app with the same source",
    },
    {
      id: "settings",
      behavior: "apps.copy-app/copy",
      caption: "The copy's Settings says what it was copied from",
    },
    {
      id: "original",
      behavior: "apps.copy-app/independent-history",
      caption: "A commit in the copy is not in the original's History",
    },
  ],
});

export const prompt = onBoth({
  prefix,
  name: "prompt",
  selfHostBuildsApps: true,
  feature: "apps.create-app",
  title: (product) => `From scratch on ${product} turns a description into a prompt for an agent`,
  proves: ["apps.create-app/prompt-for-agent"],
  checkpoints: [
    {
      id: "prompt",
      behavior: "apps.create-app/prompt-for-agent",
      caption: "The prompt to send to an agent contains the description",
    },
  ],
});

export const activate = onBoth({
  prefix,
  name: "activate",
  selfHostBuildsApps: true,
  feature: "apps.deploy",
  title: (product) => `Activate an older version of an app on ${product}`,
  proves: ["apps.deploy/activate-older-version"],
  checkpoints: [
    {
      id: "versions",
      behavior: "apps.deploy/activate-older-version",
      caption: "Versions lists both versions, the newer one active",
    },
    {
      id: "activated",
      behavior: "apps.deploy/activate-older-version",
      caption: "The older version is active after Activate version",
    },
  ],
});

export const overtaken = onBoth({
  prefix,
  name: "overtaken",
  selfHostBuildsApps: true,
  feature: "apps.deploy",
  title: (product) =>
    `Activating a version on ${product} after another deploy is refused and shows the new version`,
  proves: ["apps.deploy/activate-after-another-deploy"],
  checkpoints: [
    {
      id: "refused",
      behavior: "apps.deploy/activate-after-another-deploy",
      caption: "The dialog says that the app changed meanwhile",
    },
    {
      id: "current",
      behavior: "apps.deploy/activate-after-another-deploy",
      caption: "After Cancel, Versions lists the version that became active meanwhile",
    },
  ],
});
