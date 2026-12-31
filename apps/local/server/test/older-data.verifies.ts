import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-older-data",
  kind: "invariant",
  tests: {
    "unconverted-data-stops-the-start": {
      title:
        "data only an older version can convert stops the start, names that version and stays as it was",
      invariant: "local-keeps-data-it-cannot-convert",
    },
    "the-client-is-told-why": {
      title: "a background server refused for older data tells the client that started it why",
      invariant: "local-says-why-older-data-is-refused",
    },
    "other-data-starts": {
      title: "older data starts when no older version has anything left to convert in it",
      invariant: "local-starts-with-converted-data",
    },
  },
} as const satisfies TestFile;
