import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-tool-results",
  kind: "surface",
  surfaces: ["local-api", "mcp"],
  tests: {
    "rejected-input": {
      title:
        "a query and a mutation rejected by their input schema both advise correcting the input, while invalid mutation output still warns against repeating the change",
      verifies: [
        "tools.find-and-call/call-rejected-input",
        "mcp call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "nothing-returned-says-so": {
      title:
        "a query and a mutation that return nothing fail with an error that says the tool ran, what to return instead, and that a change may have happened",
      verifies: [
        "tools.find-and-call/call-no-usable-result",
        "mcp call",
        "http local POST /v1/tools/call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "failed-read-keeps-read-advice": {
      title:
        "a failed query called without a kind keeps read advice over HTTP and exact MCP, while a failed mutation warns about possible writes",
      verifies: [
        "tools.find-and-call/call-failed-read",
        "mcp call",
        "http local POST /v1/tools/call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "refused-before-running": {
      title:
        "a change stopped by its approval policy or called as the wrong kind writes nothing and is not reported as uncertain, while a handler error that imitates such a refusal still is",
      verifies: [
        "tools.find-and-call/call-refused-before-running",
        "mcp call",
        "http local POST /v1/tools/call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "undefined-dropped-like-json": {
      title:
        "tool results omit undefined properties and preserve array positions with or without a schema, and a mutation completes exactly once",
      verifies: [
        "tools.find-and-call/call-result-undefined",
        "http local POST /v1/tools/call",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
    "failed-program-names-finished-calls": {
      title:
        "a program that fails after calling tools names the calls that already ran, with how often, and one that failed on its first call or before any does not",
      verifies: [
        "tools.execute/program-error",
        "mcp execute",
        "http local POST /v1/apps/deploy",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;
