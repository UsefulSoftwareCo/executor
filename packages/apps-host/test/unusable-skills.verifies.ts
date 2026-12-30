import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-unusable-skills",
  kind: "invariant",
  tests: {
    "only-the-unusable-skill-is-left-out": {
      title:
        "a version stored with a skill that has no description, one that is too long or a name that is not allowed serves its other skills and tools and names the one left out, and every other app's skills stay listed",
      invariant: "apps-host-leaves-out-only-unusable-skills",
    },
  },
} as const satisfies TestFile;
