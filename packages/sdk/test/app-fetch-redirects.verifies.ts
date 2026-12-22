import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-fetch-redirects",
  kind: "invariant",
  tests: {
    "plain-credential": {
      title:
        "an app's plain credential stays with the origin it was configured for when a service redirects its fetch, and the app still reads the answer",
      invariant: "plain-credential-stays-with-its-origin",
    },
    "same-origin": {
      title:
        "that app's fetch keeps its method, headers and body on a redirect within the origin or to the https form of the host",
      invariant: "same-origin-redirect-keeps-the-request",
    },
    "other-apps": {
      title:
        "an app that holds only handles keeps the platform's own redirects, and a handle beside a plain credential is kept for the proxy to check",
      invariant: "handles-keep-platform-redirects",
    },
    "credential-address": {
      title: "that app's credential stays with its origin in any part of a redirect's address",
      invariant: "plain-credential-stays-with-its-origin-in-addresses",
    },
    chain: {
      title:
        "that app's credential stays with its origin across a chain of redirects, and userinfo in one is not used",
      invariant: "plain-credential-stays-with-its-origin-across-chains",
    },
  },
} as const satisfies TestFile;
