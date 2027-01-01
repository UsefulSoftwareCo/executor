import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-per-member-read-only",
  kind: "invariant",
  tests: {
    "aged-mark-is-read-again": {
      title:
        "a member's call to a tool their aged listing marks read-only reads the listing again and goes by the new mark; when it cannot be read within ten seconds, or the member's accounts changed meanwhile, the call counts as one that may make changes, ends its own list request and leaves a search's running",
      invariant: "apps-host-per-member-aged-read-only-mark",
    },
  },
} as const satisfies TestFile;
