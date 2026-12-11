import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-auth-tool-mode",
  kind: "invariant",
  tests: {
    "url-tool-mode-is-not-an-oauth-address": {
      title:
        "tool_mode on an MCP URL is checked and named but never changes the URL's OAuth address",
      invariant: "mcp-tool-mode-outside-oauth-address",
    },
    "grant-record-then-connection-then-default": {
      title:
        "a grant's tool mode is the one it records, else its connection's, else the default tool mode, and a sign-in that picks its connection's mode records none",
      invariant: "mcp-grant-tool-mode-resolution",
    },
    "client-family-of-name": {
      title: "client names map to their family, Antigravity included, and unknown names to other",
      invariant: "mcp-client-family-of-name",
    },
  },
} as const satisfies TestFile;
