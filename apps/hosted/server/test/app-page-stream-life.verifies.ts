import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-page-stream-life",
  kind: "invariant",
  tests: {
    "ends-by-itself": {
      title:
        "an app page's live streams check access while they are open, then end by themselves within the time one request can last",
      invariant: "app-page-streams-end-by-themselves",
    },
    "opened-together-end-apart": {
      title: "streams that pages open at the same moment end at different moments",
      invariant: "app-page-streams-end-apart",
    },
    "a-refusal-reaches-the-page": {
      title:
        "a page that opens its version stream again is told when its access has ended, and tries again when access cannot be read",
      invariant: "app-page-version-stream-tells-refusals",
    },
  },
} as const satisfies TestFile;
