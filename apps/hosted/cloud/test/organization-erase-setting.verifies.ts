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
    "too-many-in-an-hour-stop-by-themselves": {
      title:
        "when more than ten erases fall into one hour, none of an organization on hold starts, and it stays that way until an operator releases it for a number that fits",
      invariant: "too-many-erases-stop-by-themselves",
    },
    "a-release-ends-only-the-stop-it-names": {
      title:
        "a release that names an earlier stop leaves the newer one in place, one that names the latest ends it, a stop that can't be read counts as one, and writing an earlier stop again ends no newer one",
      invariant: "a-release-ends-only-the-stop-it-names",
    },
  },
} as const satisfies TestFile;
