import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-executor-1-data",
  kind: "surface",
  surfaces: ["self-host-api"],
  tests: {
    "stops-on-executor-1-data": {
      title:
        "self-host pointed at Executor 1's data directory does not start, says what to do and leaves the directory as it was",
      verifies: ["install.self-host-executor-1-data/own-directory-refused"],
    },
    "stops-as-a-new-server-beside-it": {
      title:
        "self-host with no data yet does not start as an empty server while Executor 1's volume is at /data",
      verifies: ["install.self-host-executor-1-data/new-server-beside-refused"],
    },
    "starts-with-its-own-data": {
      title: "self-host with its own data starts while Executor 1's volume is still mounted",
      verifies: ["install.self-host-executor-1-data/used-server-starts"],
    },
  },
} as const satisfies TestFile;
