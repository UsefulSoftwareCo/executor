import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-walk",
  kind: "invariant",
  tests: {
    "steps-find-what-one-read-finds": {
      title:
        "keeping on looking to the end lists the same calls, in the same order, as reading the whole range at once, for any search and filters, and every page that is not the end says so",
      invariant: "activity-steps-lose-nothing",
    },
    "steps-count-what-one-read-finds": {
      title:
        "counting in steps gives the number of calls that reading the whole range at once finds, for any search and filters, also when several calls share a moment",
      invariant: "activity-steps-count-every-call",
    },
    "a-slow-read-becomes-steps": {
      title:
        "a list whose whole range takes too long is read in steps instead of failing, and the statements after it keep their own time limit",
      invariant: "activity-slow-read-becomes-steps",
    },
  },
} as const satisfies TestFile;
