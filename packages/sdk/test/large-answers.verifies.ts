import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-answers",
  kind: "invariant",
  tests: {
    "read-in-parts": {
      title:
        "JSON read in parts of any length is the same value as when it is read whole, and text that is not JSON is refused either way",
      invariant: "json-in-parts-is-the-same-value",
    },
    "answers-in-any-form": {
      title:
        "an app's answer arrives the same whether it was sent as text, packed whole or packed in parts, and only a caller that asks gets it packed",
      invariant: "app-answers-arrive-the-same-in-every-form",
    },
    "saved-in-pieces": {
      title:
        "a list written in pieces reads back with the same tools, definitions and sizes, in pieces of bounded length",
      invariant: "listings-saved-in-pieces-read-back-the-same",
    },
    "originals-are-let-go": {
      title: "once a list's definitions are shared, nothing keeps the tools it was made from",
      invariant: "sharing-definitions-lets-the-original-tools-go",
    },
  },
} as const satisfies TestFile;
