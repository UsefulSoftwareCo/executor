import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-browser",
  kind: "invariant",
  tests: {
    "full-consent": {
      title: "an API key, which carries full authority, may drive the browser",
      invariant: "browser-full-consent-drives",
    },
    "limited-grant": {
      title: "a grant limited to selected actions or apps may not drive the browser",
      invariant: "browser-limited-grant-does-not-drive",
    },
    "page-bearer": {
      title: "a limited grant settles the status page and does not fall through to the cookie",
      invariant: "browser-limited-grant-settles-the-page",
    },
    "org-membership": {
      title: "the self-host dashboard sessions endpoint enforces organization membership",
      invariant: "browser-dashboard-checks-org-membership",
    },
    "catalog-app": {
      title:
        "the self-host catalog prepares the Executor Browser MCP app with org header and OAuth",
      invariant: "browser-self-host-catalog-app",
    },
    "browser-mcp-key-scope": {
      title:
        "a browserMcp-scoped API key is rejected everywhere except POST /api/browser-bridge/mcp",
      invariant: "browser-mcp-key-scope",
    },
  },
} as const satisfies TestFile;
