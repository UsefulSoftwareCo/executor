import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-older-data",
  kind: "invariant",
  tests: {
    "unconverted-data-stops-the-start": {
      title:
        "data only an older version can convert stops the start, names that version and stays as it was",
      invariant: "self-host-keeps-data-it-cannot-convert",
    },
    "other-data-starts": {
      title: "older data starts when no older version has anything left to convert in it",
      invariant: "self-host-starts-with-converted-data",
    },
  },
} as const satisfies TestFile;
