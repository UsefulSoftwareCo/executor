import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-flat-app-address",
  kind: "invariant",
  tests: {
    "names-one-app": {
      title:
        "an app's flat address is one DNS label of at most 63 characters whose code names that app alone, whatever its name, length and later names",
      invariant: "flat-app-address-names-one-app",
    },
    "stays-on-its-origin": {
      title:
        "signing in at a flat address, even one from before a rename, ends at the app's current one, keeps each saved account apart, and never answers for another app",
      invariant: "flat-app-address-sign-in-stays",
    },
    "unknown-addresses-answer-alike": {
      title:
        "a flat address with an invented code or a deleted organization gets the same answer, while the app's older, flat and earlier-named addresses all start its sign-in",
      invariant: "flat-app-address-unknown-alike",
    },
  },
} as const satisfies TestFile;
