import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-served-apps",
  kind: "invariant",
  tests: {
    "lists-read-only-the-callers-apps": {
      title:
        "a list request shows the new-format apps its caller may use and asks the app host about no other app",
      invariant: "mcp-lists-read-only-the-callers-apps",
    },
    "no-new-format-apps-lists-no-apps": {
      title:
        "a list for an organization with no new-format app reads that once and never reads its app list",
      invariant: "mcp-lists-without-new-format-apps-read-once",
    },
    "a-first-deploy-shows-in-the-next-request": {
      title:
        "an organization's first new-format app shows in the next request after requests that found none",
      invariant: "mcp-first-new-format-app-shows-next-request",
    },
    "a-list-opens-no-other-app": {
      title:
        "after a list, the same request is refused an app its caller may not use as if it had not listed",
      invariant: "mcp-list-opens-no-other-app",
    },
    "a-failed-read-is-asked-again": {
      title:
        "a new-format app still shows when the read of what the app host serves failed or is still running earlier in the same request",
      invariant: "mcp-served-apps-failed-read-asked-again",
    },
    "a-failed-owner-read-is-asked-again": {
      title:
        "a failed read of an organization's new-format apps is asked again in the same request, and they show",
      invariant: "mcp-failed-owner-read-asked-again",
    },
  },
} as const satisfies TestFile;
