import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-retired-local-command",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "says-what-to-do": {
      title:
        "an app that started a command in an earlier beta starts nothing, and its tool list and its calls say to remove it",
      verifies: ["tools.find-and-call/retired-local-command"],
    },
    "a-saved-list-starts-nothing": {
      title:
        "when such an app still has the tool list it saved, an approved call starts nothing and says to remove the app",
      verifies: ["tools.find-and-call/retired-local-command"],
    },
  },
} as const satisfies TestFile;
