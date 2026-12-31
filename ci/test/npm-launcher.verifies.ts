import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-npm-launcher",
  kind: "invariant",
  tests: {
    "stable-follows-setup-and-choice": {
      title:
        "a stable launcher runs the version a flag, EXECUTOR_MAJOR, the saved choice or the setup on the computer names, in that order, passes every argument on and speaks only on stderr",
      invariant: "npm-launcher-follows-setup-and-choice",
    },
    "detected-executor-2-asks-until-chosen": {
      title:
        "a stable launcher on a computer that has used both versions runs Executor 2, names both choices on stderr and in the notice for agents at every start and saves nothing, until --v1 or --v2 is given",
      invariant: "npm-launcher-asks-until-chosen",
    },
    "beta-ignores-executor-1": {
      title:
        "a beta launcher runs Executor 2 beside any Executor 1 setup and any saved choice, and records nothing",
      invariant: "npm-launcher-beta-ignores-executor-1",
    },
    "starts-together": {
      title: "two first starts at once both run Executor 1 and leave one complete copy",
      invariant: "npm-launcher-starts-together",
    },
    "unavailable-changes-nothing": {
      title:
        "without a matching Executor 1 archive the launcher stops, keeps stdout empty and leaves the setup unchanged",
      invariant: "npm-launcher-unavailable-changes-nothing",
    },
  },
} as const satisfies TestFile;
