import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-oauth-proxy-guard",
  kind: "invariant",
  tests: {
    "proxied-sign-ins-return-to-trusted-deployments": {
      title:
        "production returns a proxied sign-in to a trusted deployment and refuses any other target",
      invariant: "cloud-proxied-sign-in-returns-to-trusted-origins",
    },
    "callback-location-is-trusted": {
      title: "a callback's own redirect is held to the same origins",
      invariant: "cloud-callback-location-is-trusted",
    },
  },
} as const satisfies TestFile;
