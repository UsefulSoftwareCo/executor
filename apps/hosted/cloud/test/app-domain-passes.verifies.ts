import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-app-domain-passes",
  kind: "invariant",
  tests: {
    "a-run-reads-the-dns-records-once": {
      title:
        "a run of the app address job reads the zone's DNS records once for all of its groups, and changes only what differs",
      invariant: "app-address-runs-read-dns-once",
    },
  },
} as const satisfies TestFile;
