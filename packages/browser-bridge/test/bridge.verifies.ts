import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "browser-bridge",
  kind: "invariant",
  tests: {
    "own-organization": {
      title: "a credential sees only sessions opened for its own organization",
      invariant: "browser-credential-sees-own-organization",
    },
    "person-sessions": {
      title: "the status page lists every browser that person connected, and a credential does not",
      invariant: "browser-status-lists-the-persons-sessions",
    },
    "missing-credential": {
      title: "a missing credential is rejected and does not read another header",
      invariant: "browser-missing-credential-is-rejected",
    },
    "evaluate-schema": {
      title:
        "evaluate advertises expression and awaitPromise, and every tool advertises an optional connection",
      invariant: "browser-evaluate-takes-expression",
    },
    "advertised-tools": {
      title: "the browser MCP lists every tool the extension runs",
      invariant: "browser-mcp-lists-the-extension-tools",
    },
    "connection-names": {
      title:
        "a second browser on the same credential is named chrome, and the error uses that name",
      invariant: "browser-connection-names-are-bare",
    },
    "tool-result": {
      title: "a browser refusal is an MCP error and a screenshot is image content",
      invariant: "browser-tool-result-keeps-its-kind",
    },
    "call-timeout": {
      title: "a wait keeps the extension's own budget, and a slow page tool gets two minutes",
      invariant: "browser-call-timeout-covers-the-tool",
    },
    "timer-settlement": {
      title:
        "pickup timeout, execution timeout, session replacement, and serial delivery all settle promptly",
      invariant: "browser-timer-and-serial-settlement",
    },
    "mcp-protocol": {
      title:
        "a notification is 202, a protocol ping is empty, and dotted tool names, unknown arguments and invalid array entries are rejected",
      invariant: "browser-mcp-speaks-jsonrpc",
    },
    "session-bounds": {
      title: "a malformed session id is 400, session cap is 429, and oversized result is 413",
      invariant: "browser-session-bounds-and-validation",
    },
    "offline-label-rename": {
      title: "a reconnect keeps its name until its browser label changes",
      invariant: "browser-offline-label-rename",
    },
  },
} as const satisfies TestFile;
