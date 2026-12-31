import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-format-mismatch",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "wrong-format-version": {
      title:
        "a source that declares the other format's apps version, or none, is refused with the version its code needs, while an ordinary mistake keeps the compiler's own answer",
      verifies: [
        "apps.deploy/wrong-format-version",
        "http local GET /api/framework/release",
        "http local POST /v1/apps/deploy",
      ],
    },
  },
} as const satisfies TestFile;
