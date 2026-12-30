import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-skill-listings",
  kind: "invariant",
  tests: {
    "overlapping-listings-get-their-own-skills": {
      title:
        "overlapping skills/list requests return each caller's own skills and share one load across sessions of the same caller",
      invariant: "mcp-skill-listings-overlap-per-caller",
    },
    "each-listing-has-its-own-deadline": {
      title:
        "when the first skills/list request times out, a later request from the same caller can still receive the shared load",
      invariant: "mcp-skill-listings-independent-deadlines",
    },
  },
} as const satisfies TestFile;
