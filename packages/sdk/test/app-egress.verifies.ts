import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-egress",
  kind: "invariant",
  tests: {
    "private-network-only-for-listed-origins": {
      title:
        "an app's request goes out on the network that reaches private addresses only for an origin a self-host operator lists, and never on Cloud",
      invariant: "app-outbound-private-network-only-for-listed-origins",
    },
    "listed-origin-redirects-come-back": {
      title:
        "a redirect from a listed private origin comes back to the app unfollowed, and its next hop to an unlisted private address is refused without being sent",
      invariant: "app-outbound-private-network-never-follows-redirects",
    },
  },
} as const satisfies TestFile;
