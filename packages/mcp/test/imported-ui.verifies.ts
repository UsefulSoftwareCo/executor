import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-imported-ui",
  kind: "invariant",
  tests: {
    "opt-in-lists-imported-ui": {
      title:
        "a client without MCP Apps keeps the generic tools and cannot read a page, and one that declares the extension or sends X-Executor-MCP-Apps also lists imported UI tools under their own names with page addresses on Executor",
      invariant: "mcp-imported-ui-opt-in",
    },
    "calls-and-pages-keep-account": {
      title:
        "a call uses the account it names, and the view's later calls and page reads without one use that account, never another caller's choice",
      invariant: "mcp-imported-ui-account",
    },
    "approval-never-skipped": {
      title:
        "a UI tool that needs approval asks a client that can show the request and is refused, not run, for one that cannot",
      invariant: "mcp-imported-ui-approval",
    },
    "slow-app-never-shortens-list": {
      title:
        "a tool list waits up to a minute for a slow app, then answers with an error, and never leaves that app's UI tools out",
      invariant: "mcp-imported-ui-complete",
    },
    "unlisted-app-stays-callable": {
      title:
        "an app the host leaves out of the UI tool list takes no name there, other apps keep theirs, and its tools still run through call",
      invariant: "mcp-imported-ui-unlisted-apps",
    },
  },
} as const satisfies TestFile;
