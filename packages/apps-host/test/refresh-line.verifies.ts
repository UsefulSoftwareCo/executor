import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-refresh-line",
  kind: "invariant",
  tests: {
    "every-list-gets-a-turn": {
      title:
        "whatever tool lists are refreshed for however long, or for ever, they start in the order they came, one that takes over a quarter of a second gives up its place, no more than four hold a place at a time, and each starts as soon as a place is free",
      invariant: "apps-host-refreshes-take-turns",
    },
  },
} as const satisfies TestFile;
