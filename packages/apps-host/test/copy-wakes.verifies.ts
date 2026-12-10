import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-wakes",
  kind: "invariant",
  tests: {
    "late-wake-from-a-replaced-copy-is-dropped": {
      title:
        "a wake a copy asked for that the app host is still handling when the copy is replaced for its outbound requests is dropped, so it does not move the app's alarm",
      invariant: "apps-copy-late-wake-dropped",
    },
    "late-wake-from-an-idle-copy-is-dropped": {
      title:
        "a wake a copy asked for that the app host is still handling when the copy is let go for being idle, with the same build, is dropped, so no copy is started at that time",
      invariant: "apps-copy-late-wake-from-any-stop-dropped",
    },
  },
} as const satisfies TestFile;
