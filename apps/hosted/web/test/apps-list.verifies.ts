import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-apps-list",
  kind: "invariant",
  tests: {
    "setup-travels-with-the-page": {
      title: "the apps that need setup reach the browser with the page the server drew",
      invariant: "hosted-apps-list-setup-travels-with-the-page",
    },
  },
} as const satisfies TestFile;
