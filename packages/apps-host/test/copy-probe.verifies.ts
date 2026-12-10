import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-probe",
  kind: "invariant",
  tests: {
    "confirmed-platform-refusal-replaces-the-copy": {
      title:
        "a copy the platform stops letting send, while its stored request keeps fetching and swallowing the errors, is found silent, challenged, and found refused because the challenge cannot leave the copy, though the host counted few requests, and is replaced, resuming the request on the new copy",
      invariant: "apps-copy-replaced-after-platform-refusal",
    },
    "app-saying-too-many-subrequests-keeps-its-copy": {
      title:
        "a call whose app throws the platform's Too many subrequests text itself makes the host probe the copy; the probe arrives, so the copy is not let go and the next call runs on it",
      invariant: "apps-copy-kept-when-only-its-text-says-refused",
    },
  },
} as const satisfies TestFile;
