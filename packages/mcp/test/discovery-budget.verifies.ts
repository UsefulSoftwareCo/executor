import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-discovery-budget",
  kind: "invariant",
  tests: {
    "queued-apps-keep-their-budget": {
      title:
        "search over more apps than discovery slots loads every app that answers within the discovery wait of taking its slot, and times out only an app that never answers",
      invariant: "mcp-discovery-budget-per-app",
    },
    "caller-deadline-interrupts-discovery": {
      title: "a shorter execute deadline cancels active listings and leaves queued apps untouched",
      invariant: "mcp-discovery-caller-deadline",
    },
  },
} as const satisfies TestFile;
