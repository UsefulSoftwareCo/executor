import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-refused-skills",
  kind: "invariant",
  tests: {
    "each-refused-skill-is-named": {
      title:
        "a deploy names each skill the app's own MCP server had to leave out with its address and the reason, briefly, and says nothing for an app without one",
      invariant: "apps-host-names-refused-skills",
    },
  },
} as const satisfies TestFile;
