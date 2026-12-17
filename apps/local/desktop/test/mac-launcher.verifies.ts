import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "desktop-mac-launcher",
  kind: "invariant",
  tests: {
    "sign-and-verify-before-install": {
      title:
        "only a complete macOS launcher that passed both bundle signing and verification is ready for installation",
      invariant: "desktop-mac-launcher-signature",
    },
  },
} as const satisfies TestFile;
