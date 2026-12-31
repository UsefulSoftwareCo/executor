import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-large-skill-listing",
  kind: "invariant",
  tests: {
    "listing-lets-go-of-each-app": {
      title:
        "a skills listing holds none of the file contents of an app it has read while it waits for another",
      invariant: "mcp-skill-listing-holds-no-files",
    },
  },
} as const satisfies TestFile;
