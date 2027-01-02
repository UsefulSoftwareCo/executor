import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-connect-form",
  kind: "invariant",
  tests: {
    "credential-notes-follow-the-format": {
      title:
        "the connect form shows the earlier format's notice on where credentials are sent and its field marks only for apps of that format",
      invariant: "connect-form-notes-follow-the-format",
    },
    "new-format-lists-hosts": {
      title:
        "the connect form of an app built with apps 2 says the app can read the credential and names the hosts it lists",
      invariant: "connect-form-new-format-lists-hosts",
    },
    "new-format-machine-credential": {
      title:
        "the connect form of an app built with apps 2 has no such line where the app's own OAuth client gets the token and nobody signs in",
      invariant: "connect-form-new-format-machine-credential",
    },
  },
} as const satisfies TestFile;
