import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-deep-object",
  kind: "invariant",
  tests: {
    "every-level-named": {
      title:
        "a deepObject query parameter or form field sends each scalar under its full name, such as items[0][price], however deep its lists and objects nest",
      invariant: "openapi-deep-object-names-every-level",
    },
  },
} as const satisfies TestFile;
