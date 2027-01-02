import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-hold-setting",
  kind: "invariant",
  tests: {
    "only-the-chosen-organizations": {
      title:
        "deleted organizations are kept only where the setting chooses them, and a setting that can't be read chooses none",
      invariant: "organization-hold-only-where-chosen",
    },
  },
} as const satisfies TestFile;
