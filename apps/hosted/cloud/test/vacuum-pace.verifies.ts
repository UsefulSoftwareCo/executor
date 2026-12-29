import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-vacuum-pace",
  kind: "invariant",
  tests: {
    "sets-the-pace-and-keeps-one-set-by-hand": {
      title:
        "a deploy slows the vacuum of the two large tables, and leaves a pace set by hand and every other table alone",
      invariant: "large-tables-vacuum-at-a-set-pace",
    },
    "a-busy-table-is-left-for-the-next-deploy": {
      title:
        "a table whose vacuum is running keeps running it, the deploy goes on, reads and writes never wait, and the next deploy sets the pace",
      invariant: "setting-a-vacuum-pace-never-stops-a-vacuum",
    },
  },
} as const satisfies TestFile;
