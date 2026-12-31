import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-note-corrections",
  kind: "invariant",
  tests: {
    "every-correction-can-be-published": {
      title:
        "every correction of a release note follows the rules for a note, changes the text it names once, and keeps the audience stated for the old text",
      invariant: "release-note-corrections-can-be-published",
    },
    "only-the-named-note-changes": {
      title:
        "a correction replaces only the exact text of the pull request it names, and leaves every other note as written",
      invariant: "release-note-correction-changes-one-note",
    },
  },
} as const satisfies TestFile;
