import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-browser",
  kind: "invariant",
  tests: {
    "api-bearer": {
      title: "a presented Authorization is the only local credential",
      invariant: "browser-local-authorization-is-the-only-credential",
    },
    "oauth-consent": {
      title: "a local OAuth grant may drive the browser only with full consent",
      invariant: "browser-local-oauth-requires-full-consent",
    },
    "page-cookie": {
      title: "the local status page requires the host allowlist and a signed-in cookie",
      invariant: "browser-local-page-requires-the-session-cookie",
    },
  },
} as const satisfies TestFile;
