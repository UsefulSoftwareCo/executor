import { onBoth } from "./hosted-pair.ts";

export const noVersion = onBoth({
  prefix: "hosted-app",
  name: "no-version",
  feature: "apps.app-page",
  title: (product) => `An app on ${product} that was never deployed says No version yet`,
  proves: ["apps.app-page/no-version-yet"],
  checkpoints: [
    {
      id: "no-version",
      behavior: "apps.app-page/no-version-yet",
      caption: "The new app says it has no version yet",
    },
  ],
});

export const source = onBoth({
  prefix: "hosted-app",
  name: "source",
  feature: "apps.source",
  title: (product) => `An app's Source on ${product} lists its files and its History lists commits`,
  proves: ["apps.source/browse-files", "apps.source/history"],
  checkpoints: [
    {
      id: "files",
      behavior: "apps.source/browse-files",
      caption: "Source lists the working files and shows the chosen one",
    },
    {
      id: "history",
      behavior: "apps.source/history",
      caption: "History lists the commits with their messages",
    },
  ],
});

export const deploy = onBoth({
  prefix: "hosted-app",
  name: "deploy",
  feature: "apps.deploy",
  selfHostBuildsApps: true,
  title: (product) =>
    `Deploy latest on ${product} builds the newest commit, and a later commit is marked Not deployed`,
  proves: ["apps.deploy/deploy-latest", "apps.deploy/not-deployed-marker"],
  checkpoints: [
    {
      id: "deployed",
      behavior: "apps.deploy/deploy-latest",
      caption: "Deploy latest makes the newest commit the active version",
    },
    {
      id: "not-deployed",
      behavior: "apps.deploy/not-deployed-marker",
      caption: "A newer commit is marked Not deployed",
    },
  ],
});

export const overview = onBoth({
  prefix: "hosted-app",
  name: "overview",
  selfHostBuildsApps: true,
  feature: "apps.app-page",
  title: (product) =>
    `A deployed app's Overview on ${product} shows its accounts, tools and source, and links to each tab`,
  proves: ["apps.app-page/overview"],
  checkpoints: [
    {
      id: "overview",
      behavior: "apps.app-page/overview",
      caption: "Overview shows the app's accounts, a preview of its tools and its source",
    },
    {
      id: "tools",
      behavior: "apps.app-page/overview",
      caption: "View all opens the same app's Tools tab",
    },
    {
      id: "source",
      behavior: "apps.app-page/overview",
      caption: "View files opens the same app's Source tab",
    },
  ],
});

export const hidden = onBoth({
  prefix: "hosted-app",
  name: "hidden",
  feature: "apps.app-page",
  title: (product) =>
    `On ${product}, someone who can use an app but not edit it gets no Source or Versions tab`,
  proves: ["apps.app-page/source-hidden-without-access"],
  checkpoints: [
    {
      id: "member",
      behavior: "apps.app-page/source-hidden-without-access",
      caption: "A member who can use the app sees it without Source and Versions",
    },
  ],
});
