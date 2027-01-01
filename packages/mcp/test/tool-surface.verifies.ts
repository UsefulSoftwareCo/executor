import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-tool-surface",
  kind: "invariant",
  tests: {
    "legacy-surface-unchanged": {
      title:
        "legacy mode, an executor-cli client under optimized, a grant without its own apps and an unreadable app list keep the five or six generic tools with their descriptions and the host's instructions",
      invariant: "mcp-tool-surface-legacy-unchanged",
    },
    "tools-follow-mode-and-client": {
      title:
        "per-app and optimized list one router per app (with executor-cli staying legacy), all-tools pages every tool directly with the generic tools on the first page, with safe unique names, surfaced tools first, search and call indexing connected apps, and descriptors projected for the negotiated protocol",
      invariant: "mcp-tool-surface-follows-mode-and-client",
    },
    "instructions-lead-with-connected-apps": {
      title:
        "dynamic instructions open with one line of at most 245 characters naming the connected app slugs, never a heading, stay within 3,500 characters, and match on server/discover",
      invariant: "mcp-tool-surface-instructions-first-line",
    },
    "surface-tools-call-through-call": {
      title:
        "calling a router with no operation searches its app, explicit operations (including list) and direct tools run through call with approval and resume and the generic call tool's result, and tools the surface does not show are not found",
      invariant: "mcp-tool-surface-calls-through-call",
    },
    "router-pages-end": {
      title:
        "following next from a router's listing through the router or search reads every tool once and ends, and input a listing cannot use is refused instead of returning the first page again",
      invariant: "mcp-router-pages-end",
    },
    "tool-names-search-their-app": {
      title:
        "search given an app's MCP tool name as its namespace, such as my_app for my-app, returns what it returns for the app's slug",
      invariant: "mcp-tool-names-search-their-app",
    },
    "surface-tools-call-without-session": {
      title:
        "a sessionless MCP 2026-07-28 tools/call to a router or direct tool runs it under its own Mcp-Name header, and a header naming another tool is still refused as a mismatch",
      invariant: "mcp-tool-surface-calls-without-session",
    },
    "surface-approvals-follow-mode": {
      title:
        "a router operation or direct tool that needs approval completes at once in automatic mode, pauses with an approval link that resumes once answered in browser mode, and in native mode completes on the client's approval and asks the client for input through elicitation",
      invariant: "mcp-tool-surface-approvals-follow-mode",
    },
    "resume-listing-fits-every-mode": {
      title:
        "a client that keeps the resume tool listed in one approval mode can use it in another: response is listed as optional, browser mode ignores one and waits for the browser's answer, and model mode refuses its absence and keeps the request waiting",
      invariant: "mcp-resume-listing-fits-every-mode",
    },
    "surface-reads-bounded": {
      title:
        "initialize, tools/list and tools/call read the backend no more often for a fixed grant in every mode and client than the surface did before it moved onto effect's tool source, and an all-tools page cut at 2,500 tools opens at most seven apps and makes at most one page read more",
      invariant: "mcp-tool-surface-reads-bounded",
    },
    "surface-reads-in-flight-bounded": {
      title:
        "one tools/list reads side by side in every surfaced mode, and a JSON-RPC batch of them never has more than eight catalog reads in flight at once, however many lists and apps it holds",
      invariant: "mcp-tool-surface-reads-in-flight-bounded",
    },
    "account-beside-operation": {
      title:
        "a router call that names its account beside the operation asks the search index once whether the operation takes one, runs exactly once whatever the index answers, waits out an answer that a frozen database delays by 40 seconds, and gets its input as given when the index fails, never answers or does not know the operation, while a call that names two different accounts never runs",
      invariant: "mcp-router-account-beside-operation",
    },
    "calls-carry-their-client-session": {
      title:
        "every tool call and approval resume reaches the backend carrying one opaque client session for its MCP session, the same across that session's calls and another for another MCP session of the same caller",
      invariant: "mcp-calls-carry-their-client-session",
    },
    "surface-follows-grant": {
      title:
        "two grants on one server see only their own apps in tools, instructions and calls, and a revoked app's tool stops answering",
      invariant: "mcp-tool-surface-follows-grant",
    },
  },
} as const satisfies TestFile;
