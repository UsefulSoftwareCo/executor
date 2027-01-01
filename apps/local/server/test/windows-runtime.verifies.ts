import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-windows-runtime",
  kind: "invariant",
  tests: {
    "only-when-windows-says-so": {
      title:
        "the Visual C++ runtime counts as missing only when Windows itself refuses to start the app runtime for lack of a file",
      invariant: "local-windows-runtime-missing-is-certain",
    },
    "also-when-bun-shortens-the-status": {
      title:
        "the packaged Executor, which runs on Bun and gets only the last byte of Windows' status, recognizes the missing runtime too",
      invariant: "local-windows-runtime-missing-is-seen-on-bun",
    },
  },
} as const satisfies TestFile;
