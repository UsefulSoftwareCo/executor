import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-early-presses",
  kind: "invariant",
  tests: {
    "only-an-opener-still-in-its-place-opens-late": {
      title:
        "a press on a button that only opens something is carried out once when the page is ready within three seconds of the press beginning and that button is still there, and every other early press is dropped",
      invariant: "early-presses-only-open-what-was-pressed",
    },
    "overlapping-keys-open-only-a-whole-press": {
      title:
        "keys that overlap on a button that only opens something carry out only a last press that nothing else interrupted",
      invariant: "overlapping-early-keys-open-only-a-whole-press",
    },
  },
} as const satisfies TestFile;
