import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-database-upkeep",
  kind: "invariant",
  tests: {
    "the-database-stops-growing": {
      title: "new rows take the space of deleted ones and the indexes shrink",
      invariant: "self-host-database-reuses-deleted-space",
    },
    "a-mark-is-stored-first": {
      title: "storage holds a table's mark before the table's vacuum starts",
      invariant: "self-host-stores-a-mark-before-its-vacuum",
    },
    "a-crash-loses-nothing": {
      title:
        "a crash after a large write in the middle of the upkeep keeps every row and leaves the indexes sound",
      invariant: "self-host-upkeep-survives-a-crash",
    },
  },
} as const satisfies TestFile;
