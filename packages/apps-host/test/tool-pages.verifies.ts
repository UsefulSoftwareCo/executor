import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-tool-pages",
  kind: "invariant",
  tests: {
    "pages-hold-the-limit-and-add-up": {
      title:
        "listing an app's tools with a limit returns at most that many and a cursor while more remain, and its pages together hold every tool once, also two with one name",
      invariant: "apps-host-tool-pages-hold-the-limit",
    },
    "next-page-follows-a-redeploy": {
      title:
        "a cursor from before a deploy continues with the new version's tools that come after it, also when the tool it was taken from is gone",
      invariant: "apps-host-tool-pages-follow-a-deploy",
    },
  },
} as const satisfies TestFile;
