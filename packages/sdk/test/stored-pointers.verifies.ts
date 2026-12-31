import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-stored-pointers",
  kind: "invariant",
  tests: {
    "earlier-versions-refuse-a-pointer": {
      title:
        "an account with a field kept elsewhere is read back whole by this version and refused by one from before such fields, never read as a value",
      invariant: "stored-pointers-are-refused-by-earlier-versions",
    },
  },
} as const satisfies TestFile;
