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
    "earlier-release-reads-rows": {
      title:
        "a session stored and used again by this release still has the time and the session the release before it reads",
      invariant: "cloud-mcp-session-store-rows-read-by-earlier-release",
    },
    "idle-session-expires": {
      title:
        "a request for a stored session that was not used for more than seven days gets 404 and does not bring it back",
      invariant: "cloud-mcp-session-store-expires-idle-sessions",
    },
  },
} as const satisfies TestFile;
