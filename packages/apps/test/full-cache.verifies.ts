import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-full-cache",
  kind: "invariant",
  tests: {
    oldest: {
      title: "a full cache makes room by removing its oldest entries, never one being loaded",
      invariant: "apps-full-cache-removes-oldest",
    },
    catalog: {
      title: "a remote catalog stays readable while a full cache removes its parts",
      invariant: "apps-full-cache-catalog-readable",
    },
    skills: {
      title: "a skill catalog stays readable while a full cache removes its chunks",
      invariant: "apps-full-cache-skills-readable",
    },
  },
} as const satisfies TestFile;
