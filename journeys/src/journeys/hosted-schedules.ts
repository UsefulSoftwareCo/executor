import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-schedules";

export const list = onBoth({
  prefix,
  name: "list",
  selfHostBuildsApps: true,
  feature: "automation.schedules",
  title: (product) => `Schedules on ${product} lists the schedules the app declares`,
  proves: ["automation.schedules/list"],
  checkpoints: [
    {
      id: "listed",
      behavior: "automation.schedules/list",
      caption: "The app's schedule is listed, paused",
    },
  ],
});

export const enablePause = onBoth({
  prefix,
  name: "pause",
  selfHostBuildsApps: true,
  feature: "automation.schedules",
  title: (product) =>
    `Enable a schedule on ${product}, then pause it, and both stick after a reload`,
  proves: ["automation.schedules/enable-and-pause"],
  checkpoints: [
    {
      id: "enabled",
      behavior: "automation.schedules/enable-and-pause",
      caption: "After enabling and reloading, the schedule is enabled",
    },
    {
      id: "paused",
      behavior: "automation.schedules/enable-and-pause",
      caption: "After pausing and reloading, the schedule is paused",
    },
  ],
});

export const needsAccount = onBoth({
  prefix,
  name: "account",
  selfHostBuildsApps: true,
  feature: "automation.schedules",
  title: (product) =>
    `An app without its account on ${product} says to link one before its schedules load`,
  proves: ["automation.schedules/needs-account"],
  checkpoints: [
    {
      id: "link-first",
      behavior: "automation.schedules/needs-account",
      caption: "Schedules asks for a linked account first",
    },
  ],
});

export const notDeployed = onBoth({
  prefix,
  name: "no-version",
  feature: "automation.schedules",
  title: (product) =>
    `An app with no version on ${product} says to deploy it before its schedules load`,
  proves: ["automation.schedules/not-deployed"],
  checkpoints: [
    {
      id: "deploy-first",
      behavior: "automation.schedules/not-deployed",
      caption: "Schedules asks for a deploy first",
    },
  ],
});

export const appSchedule = onBoth({
  prefix: "hosted-schedules",
  name: "app-only",
  feature: "automation.schedules",
  title: (product) =>
    `On ${product}, a member who cannot edit an app cannot change its app schedules`,
  selfHostBuildsApps: true,
  proves: ["automation.schedules/only-editors-change-app-schedules"],
  checkpoints: [
    {
      id: "member",
      behavior: "automation.schedules/only-editors-change-app-schedules",
      caption: "A member sees the app schedule without its controls, and why",
    },
  ],
});
