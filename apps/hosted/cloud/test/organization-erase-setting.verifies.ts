import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-erase-setting",
  kind: "invariant",
  tests: {
    "only-known-choices": {
      title:
        "without the setting only an organization's records are erased, and a setting that can't be read fails instead of choosing something",
      invariant: "organization-erase-setting-is-exact",
    },
    "a-pause-keeps-every-hold": {
      title:
        "while erasing is paused the job starts no erase, neither of an organization whose time is over nor of one without an owner",
      invariant: "a-pause-starts-no-erase",
    },
  },
} as const satisfies TestFile;
