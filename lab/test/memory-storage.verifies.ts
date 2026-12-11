import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-memory-storage",
  kind: "invariant",
  tests: {
    "on-linux-in-memory-or-refused": {
      title:
        "on Linux an instance's runtime storage goes on a memory filesystem, and one that is not, or has less free than an instance needs, is refused naming the path and what it found; elsewhere the storage stays in place",
      invariant: "runtime-storage-on-linux-in-memory-or-refused",
    },
    "holds-what-it-held-and-leaves-nothing": {
      title:
        "storage moved into memory holds what it held behind a link at its path, a directory mounted from memory is cleared before it goes, and stopping leaves nothing in memory or at the path",
      invariant: "runtime-storage-in-memory-holds-and-leaves-nothing",
    },
  },
} as const satisfies TestFile;
