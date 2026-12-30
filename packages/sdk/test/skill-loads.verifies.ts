import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-skill-loads",
  kind: "invariant",
  tests: {
    "one-skill-reads-its-own-files": {
      title:
        "reading one small skill of a 16 MB catalog reads only that skill's files from the app's cache, and listing the names reads no files",
      invariant: "skill-read-loads-one-skill",
    },
    "a-harmed-part-is-loaded-again": {
      title:
        "a skill read or list that meets a missing or damaged part of the stored catalog loads the catalog again and answers in full",
      invariant: "harmed-skill-catalog-is-loaded-again",
    },
    "a-changed-catalog-replaces-the-stored-one": {
      title:
        "reads during a refresh get whole files of one version, and after it skills removed, renamed, larger than a cache entry or all gone upstream answer as published",
      invariant: "changed-skill-catalog-replaces-the-stored-one",
    },
    "the-list-function-runs-again-only-for-files": {
      title:
        "an app's skill list function that throws or returns bad or repeated names runs once and fails as before, and runs again only when it looked inside or copied files that were not loaded or a stored part was missing",
      invariant: "skill-list-function-runs-again-only-for-files",
    },
    "overlapping-reads-that-look-add-no-loads": {
      title:
        "skill reads that overlap while the app's list function looks inside files each load the catalog no more often than one read alone",
      invariant: "overlapping-skill-reads-load-no-more-than-alone",
    },
    "skills-an-app-keeps-between-reads-stay-readable": {
      title:
        "skills that an app loads once and keeps answer every later read and list in full, also when its list function looks inside their files",
      invariant: "skills-an-app-keeps-stay-readable",
    },
    "a-build-without-selection-is-never-asked-for-one": {
      title:
        "an app built before single skill reads gets the request it knows and its skills still read and list",
      invariant: "skill-selection-only-for-apps-that-declare-it",
    },
  },
} as const satisfies TestFile;
