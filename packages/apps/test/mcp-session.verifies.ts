import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-mcp-session",
  kind: "invariant",
  tests: {
    "client-sessions-never-share-an-upstream-session": {
      title:
        "two client sessions calling one MCP router with the same account, the app's, their own or none, each keep an upstream session of their own, so state one sets is neither read nor replaced by the other",
      invariant: "apps-mcp-session-kept-per-client-session",
    },
    "calls-without-a-client-session-keep-none": {
      title:
        "an MCP router invoked without a client session opens and ends an upstream session for each call, so no state passes from one call to the next",
      invariant: "apps-mcp-session-not-kept-without-a-client-session",
    },
    "cold-isolate-finds-only-its-client-sessions": {
      title:
        "a cold isolate finds the upstream session a client session kept in the app's cache, for that client session only",
      invariant: "apps-mcp-session-kept-in-the-app-cache-per-client-session",
    },
    "a-call-that-began-is-not-sent-again": {
      title:
        "a tool runs once when the server denies access after it ran or refuses the reply to its ping during a call on a kept session, and once when the server lost the session before the call",
      invariant: "apps-mcp-calls-that-began-are-not-sent-again",
    },
  },
} as const satisfies TestFile;
