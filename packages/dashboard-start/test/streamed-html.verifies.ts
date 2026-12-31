import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-streamed-html",
  kind: "invariant",
  tests: {
    "a-page-with-parked-html-is-not-settled": {
      title:
        "a page whose streamed HTML still waits for its place is not settled, whether React moves it in or drops it because the page drew that part first",
      invariant: "parked-streamed-html-is-not-settled",
    },
  },
} as const satisfies TestFile;
