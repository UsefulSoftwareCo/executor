import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-rollback-data",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "a-version-that-cannot-open-the-data-is-refused": {
      title:
        "rolling back or downgrading to a version that cannot open the data changes nothing, leaves the background server running and names the versions that can",
      verifies: ["install.upgrade/older-version-cannot-open-data", "cli executor upgrade"],
    },
    "a-first-start-is-not-taken-for-no-data": {
      title:
        "rolling back while a server is still creating its data changes nothing, and works once that server is stopped",
      verifies: ["install.upgrade/older-version-cannot-open-data"],
    },
    "an-early-server-may-have-data-left-to-convert": {
      title:
        "rolling back past beta 85 while beta 85 or an earlier version runs changes nothing, and works once it is stopped",
      verifies: ["install.upgrade/older-version-cannot-open-data"],
    },
    "data-that-appears-meanwhile-is-checked": {
      title:
        "a downgrade is refused when a newer version has saved data between the first check and the switch",
      verifies: ["install.upgrade/older-version-cannot-open-data"],
    },
    "a-version-that-can-open-the-data-is-switched-to": {
      title: "rolling back to a version that can open the data switches to it",
      verifies: ["install.upgrade/rollback-standalone"],
    },
  },
} as const satisfies TestFile;
