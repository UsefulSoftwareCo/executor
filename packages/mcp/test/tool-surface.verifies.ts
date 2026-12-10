import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-tool-surface",
  kind: "invariant",
  tests: {
    "legacy-surface-unchanged": {
      title:
        "legacy mode, an executor-cli client under optimized, and a grant without its own apps keep the five or six generic tools with their descriptions and the host's instructions",
      invariant: "mcp-tool-surface-legacy-unchanged",
    },
    "tools-follow-mode-and-client": {
      title:
        "per-app and optimized list one router per app (with executor-cli staying legacy), all-tools pages every tool directly with the generic tools on the first page, with safe unique names and search and call indexing connected apps",
      invariant: "mcp-tool-surface-follows-mode-and-client",
    },
    "instructions-lead-with-connected-apps": {
      title:
        "dynamic instructions open with one line of at most 245 characters naming the connected app slugs, never a heading, and stay within 3,500 characters",
      invariant: "mcp-tool-surface-instructions-first-line",
    },
    "surface-tools-call-through-call": {
      title:
        "calling a router with no operation searches its app, explicit operations (including list) and direct tools run through call with approval and resume, and tools the surface does not show are not found",
      invariant: "mcp-tool-surface-calls-through-call",
    },
    "surface-follows-grant": {
      title: "two grants on one server see only their own apps in tools, instructions and calls",
      invariant: "mcp-tool-surface-follows-grant",
    },
    "stateless-calls-keep-mcp-name": {
      title:
        "a 2026-07-28 tools/call naming a listed router or direct tool, with Mcp-Name equal to that name, runs like the same call in a session, never answering -32020",
      invariant: "mcp-tool-surface-stateless-name-header",
    },
  },
} as const satisfies TestFile;
