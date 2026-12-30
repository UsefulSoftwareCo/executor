import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-unlistable-skills",
  kind: "invariant",
  tests: {
    "one-app-never-fails-the-listing": {
      title:
        "when one app's skills cannot be put into the answer, listing every app's skills still answers with the others' and says which app's could not be listed",
      invariant: "mcp-one-app-never-fails-the-skills-listing",
    },
  },
} as const satisfies TestFile;
