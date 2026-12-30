import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-direct-listing",
  kind: "invariant",
  tests: {
    "listing-is-the-same-text": {
      title:
        "all-tools mode answers tools/list with the same bytes, property order and nulls included, whether or not the database sends the tools' output schemas",
      invariant: "mcp-direct-listing-same-without-output",
    },
    "shared-definitions-stay-listed": {
      title:
        "all-tools mode lists every tool with the definitions its input uses, whether its output shares them, has its own or is the only one with any, and reads no output schema and no definition only an output uses",
      invariant: "mcp-direct-listing-reads-input-definitions",
    },
    "unreadable-text-hides-no-tool": {
      title:
        "a tool holding a NUL or half a surrogate pair, which Postgres cannot take out of JSON, is listed in all-tools mode with the app's other tools",
      invariant: "mcp-direct-listing-survives-unreadable-text",
    },
    "signatures-keep-output-types": {
      title:
        "search, describe and execute still read each tool's output schema and show its output type",
      invariant: "mcp-signatures-keep-output-types",
    },
  },
} as const satisfies TestFile;
