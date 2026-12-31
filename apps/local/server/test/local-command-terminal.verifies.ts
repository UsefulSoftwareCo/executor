import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-command-terminal",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "needs-a-terminal": {
      title: "without a terminal the command refuses, and the question stays open",
      verifies: ["apps.add-local-command/terminal-only"],
    },
    "refuses-an-agents-terminal": {
      title: "in a terminal that an agent started the command refuses, and the question stays open",
      verifies: ["apps.add-local-command/terminal-only"],
    },
    "takes-the-persons-answer": {
      title: "in the person's own terminal it shows the whole command and takes the answer",
      verifies: ["apps.add-local-command/answer-in-terminal"],
    },
  },
} as const satisfies TestFile;
