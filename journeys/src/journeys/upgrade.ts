import type { Journey } from "../contracts/journey.ts";

export const outdatedNotice = {
  id: "upgrade.outdated-notice",
  feature: "install.upgrade",
  surface: "cli",
  title: "When a command fails and a newer release exists, the error says which",
  instance: "local",
  proves: ["install.upgrade/outdated-cli-notice"],
  checkpoints: [],
} as const satisfies Journey;

export const unknownRelease = {
  id: "upgrade.unknown-release",
  feature: "install.upgrade",
  surface: "cli",
  title: "executor upgrade to a release that does not exist is refused, naming it",
  instance: "none",
  proves: ["install.upgrade/unknown-release-refused"],
  checkpoints: [],
} as const satisfies Journey;
