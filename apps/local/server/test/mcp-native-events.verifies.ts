import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-mcp-native-events",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "client-approvals-list-events": {
      title:
        "a connection with approvals in the client lists events on 2026-07-28 while its tool calls keep the session protocols",
      verifies: ["approvals.agent-approvals/client-approvals-keep-events"],
    },
    "client-approvals-subscribe-events": {
      title:
        "a connection with approvals in the client subscribes a verified callback to events on 2026-07-28",
      verifies: ["approvals.agent-approvals/client-approvals-keep-events"],
    },
    "client-approvals-unsubscribe-events": {
      title: "a connection with approvals in the client ends its event subscription on 2026-07-28",
      verifies: ["approvals.agent-approvals/client-approvals-keep-events"],
    },
  },
} as const satisfies TestFile;
