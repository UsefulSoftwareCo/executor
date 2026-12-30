import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "utils-url-policy",
  kind: "invariant",
  tests: {
    "no-private-destination": {
      title: "no spelling of a private address is admitted as a destination",
      invariant: "destination-never-a-private-address",
    },
    "no-private-resolution": {
      title: "a name that resolves to any private address is refused",
      invariant: "resolved-name-never-reaches-a-private-address",
    },
    "only-listed-private-origins": {
      title:
        "app code reaches a private address only at an origin its operator lists in full, never at another scheme, port or spelling of it",
      invariant: "app-egress-reaches-only-listed-private-origins",
    },
    "url-secrets-removed": {
      title: "cleaned text keeps no URL password, query or fragment",
      invariant: "url-secrets-removed-from-text",
    },
  },
} as const satisfies TestFile;
