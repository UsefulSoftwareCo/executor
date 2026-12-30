import type { Journey } from "../contracts/journey.ts";

export const list = {
  id: "schedules.list",
  feature: "automation.schedules",
  surface: "local-web",
  title: "Schedules lists the schedules the app declares",
  instance: "local",
  proves: ["automation.schedules/list"],
  checkpoints: [
    {
      id: "listed",
      behavior: "automation.schedules/list",
      caption: "The app's schedule is listed, paused",
    },
  ],
} as const satisfies Journey;

export const enablePause = {
  id: "schedules.enable-pause",
  feature: "automation.schedules",
  surface: "local-web",
  title: "Enable a schedule, then pause it, and both stick after a reload",
  instance: "local",
  proves: ["automation.schedules/enable-and-pause"],
  checkpoints: [
    {
      id: "paused",
      behavior: "automation.schedules/enable-and-pause",
      caption: "After pausing and reloading, the schedule is paused",
    },
  ],
} as const satisfies Journey;

export const needsAccount = {
  id: "schedules.needs-account",
  feature: "automation.schedules",
  surface: "local-web",
  title: "An app without its account says to link one before its schedules load",
  instance: "local",
  proves: ["automation.schedules/needs-account"],
  checkpoints: [
    {
      id: "link-first",
      behavior: "automation.schedules/needs-account",
      caption: "Schedules asks for a linked account first",
    },
  ],
} as const satisfies Journey;

export const notDeployed = {
  id: "schedules.not-deployed",
  feature: "automation.schedules",
  surface: "local-web",
  title: "An app with no version says to deploy it before its schedules load",
  instance: "local",
  proves: ["automation.schedules/not-deployed"],
  checkpoints: [
    {
      id: "deploy-first",
      behavior: "automation.schedules/not-deployed",
      caption: "Schedules asks for a deploy first",
    },
  ],
} as const satisfies Journey;

export const runNow = {
  id: "schedules.run-now",
  feature: "automation.schedules",
  surface: "local-web",
  title: "Run a schedule now with browser approvals, and its call waits on Approvals",
  instance: "local",
  proves: ["automation.schedules/approval-mode", "automation.schedules/run-now"],
  checkpoints: [
    {
      id: "browser-approvals",
      behavior: "automation.schedules/approval-mode",
      caption: "The schedule uses Browser approvals",
    },
    {
      id: "running",
      behavior: "automation.schedules/run-now",
      caption: "Run now shows the run active",
    },
  ],
} as const satisfies Journey;
