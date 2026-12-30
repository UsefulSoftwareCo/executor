import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "utils-redirect-target",
  kind: "invariant",
  tests: {
    "agrees-with-the-browser": {
      title: "an accepted redirect goes to the origin the check reported, and ordinary ones pass",
      invariant: "redirect-target-is-where-the-browser-goes",
    },
  },
} as const satisfies TestFile;
