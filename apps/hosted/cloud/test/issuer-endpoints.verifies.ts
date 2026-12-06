import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-issuer-endpoints",
  kind: "invariant",
  tests: {
    "sign-in-endpoints-on-the-issuer-origin": {
      title:
        "authorization-server metadata lists every sign-in endpoint the issuer host answers on the issuer's origin, and leaves every other member as Better Auth wrote it",
      invariant: "cloud-sign-in-endpoints-on-the-issuer-origin",
    },
  },
} as const satisfies TestFile;
