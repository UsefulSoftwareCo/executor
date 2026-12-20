import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-workerd-archive",
  kind: "invariant",
  tests: {
    "build-takes-only-the-pinned-archive": {
      title:
        "a self-host image build given an archive directory takes workerd from it only when it holds the pinned archive, and otherwise stops naming the file it looked for",
      invariant: "self-host-build-takes-only-the-pinned-workerd-archive",
    },
  },
} as const satisfies TestFile;
