import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-auth-client-left",
  kind: "invariant",
  tests: {
    "a-half-sent-request-goes-no-further": {
      title: "a sign-in request whose client leaves while sending it is not handled",
      invariant: "cloud-auth-half-sent-requests-are-not-handled",
    },
    "only-the-client-leaving-is-499": {
      title: "a sign-in request that cannot be read is a server error unless its client left",
      invariant: "cloud-auth-unread-requests-stay-errors",
    },
    "a-large-request-is-still-refused": {
      title: "a sign-in request past its limit is refused without reading it whole",
      invariant: "cloud-auth-request-read-is-bounded",
    },
    "a-failure-says-its-kind": {
      title: "a sign-in request that fails unexpectedly has the kind of its error in the trace",
      invariant: "cloud-auth-failures-say-their-kind",
    },
    "a-saved-error-holds-no-value": {
      title: "a saved sign-in error holds only its kind and listed words",
      invariant: "cloud-auth-saved-errors-hold-no-values",
    },
  },
} as const satisfies TestFile;
