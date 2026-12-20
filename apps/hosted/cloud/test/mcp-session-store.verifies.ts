import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-session-store",
  kind: "invariant",
  tests: {
    "earlier-effect-rows-restore": {
      title:
        "a session Cloud stored before the Effect upgrade, in the format Effect 4.1.4 wrote, restores on the next request to its id and is kept",
      invariant: "cloud-mcp-session-store-restores-earlier-rows",
    },
  },
} as const satisfies TestFile;
