import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-wakes-kept",
  kind: "invariant",
  tests: {
    "late-far-wake-keeps-the-replacement-wake": {
      title:
        "a far wake a replaced copy asked for, arriving after the copy of the same build that replaced it told the host its own wake, does not lose that wake: the host reads the running copy at the earlier time and its deferred work runs then",
      invariant: "apps-copy-late-wake-after-replacement-keeps-wake",
    },
    "wake-told-while-the-alarm-reads-the-copy-is-kept": {
      title:
        "a wake the copy tells the host while the host's alarm is reading the copy's status is not overwritten by the status the alarm read before it, so the copy, let go as idle, starts again at that wake",
      invariant: "apps-copy-wake-told-during-alarm-kept",
    },
  },
} as const satisfies TestFile;
