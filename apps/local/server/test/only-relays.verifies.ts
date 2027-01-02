import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-only-relays",
  kind: "invariant",
  tests: {
    "only-a-plain-relay-skips-the-whole-cli": {
      title:
        "only executor mcp with its own flags runs without the whole CLI; help, version, completions, unknown flags and flags before mcp get all of it",
      invariant: "cli-relay-start-is-unambiguous",
    },
  },
} as const satisfies TestFile;
