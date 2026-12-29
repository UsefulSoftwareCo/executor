import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-page-cookies",
  kind: "invariant",
  tests: {
    "read-by-exact-name": {
      title:
        "an app page reads its sign-in cookies by their exact name, among any other cookies, and only when they are sent once",
      invariant: "app-page-cookies-read-by-exact-name",
    },
  },
} as const satisfies TestFile;
