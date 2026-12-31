import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-catalog-updates",
  kind: "invariant",
  tests: {
    "updates-need-the-control": {
      title:
        "catalog updates move only the apps the control names, and nothing while it is absent, unreadable, not valid or says stop, also when it changes while a release builds",
      invariant: "catalog-updates-need-the-control",
    },
    "updates-need-a-valid-list": {
      title:
        "catalog updates move nothing on a list that is unsigned, signed by another key, expired, not valid yet or older than one already used, on files that differ from it, or within 24 hours of a release",
      invariant: "catalog-updates-need-a-valid-list",
    },
    "updates-halt-and-go-back": {
      title:
        "a step of catalog updates ends at its number of apps, halts at its number of failures, and an updated app goes back to its version and source unless it was changed since",
      invariant: "catalog-updates-halt-and-go-back",
    },
    "updates-settle-what-was-interrupted": {
      title:
        "an update cut short at any point is settled by the next step that names the app, whatever the catalog has released since: one that went live counts in its step and can go back, one that did not leaves the source",
      invariant: "catalog-updates-settle-what-was-interrupted",
    },
    "updates-look-again": {
      title:
        "an app that could not follow a release because it was turned off, never opened or changed follows it once that is over",
      invariant: "catalog-updates-look-again",
    },
  },
} as const satisfies TestFile;
