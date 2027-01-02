import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-unusual-hosts",
  kind: "invariant",
  tests: {
    "a-saved-app-with-any-hosts-stays-listed": {
      title:
        "an app that was saved with hosts a deploy would refuse is listed with them, beside every other app",
      invariant: "apps-host-lists-apps-with-any-saved-hosts",
    },
    "an-unreadable-provider-hides-no-app": {
      title:
        "a saved app whose provider cannot be read is listed without that account, and every other app is listed as before",
      invariant: "apps-host-unreadable-provider-hides-no-app",
    },
    "a-refused-deploy-changes-nothing": {
      title:
        "a deploy whose hosts or provider cannot be used is refused with the reason, and the version that was active stays active",
      invariant: "apps-host-refuses-unusable-providers-before-activation",
    },
    "a-corrected-deploy-repairs-the-app": {
      title: "deploying a saved app again with a usable provider succeeds and lists its account",
      invariant: "apps-host-corrected-deploy-repairs",
    },
    "a-host-name-in-capitals-works": {
      title:
        "an app that writes a host name in capitals deploys, is listed, and its account can be linked and used for requests to that host",
      invariant: "apps-host-accepts-host-names-in-capitals",
    },
    "a-run-without-a-readable-provider-is-refused": {
      title:
        "a run that needs an account whose provider cannot be read is refused with the reason, and gets neither that key nor another account's",
      invariant: "apps-host-refuses-keys-of-unreadable-providers",
    },
    "an-unreadable-provider-keeps-its-account": {
      title:
        "a saved account and its link stay as they are when its provider cannot be read: after a list, a run, a refused deploy and a deploy that repairs the app",
      invariant: "apps-host-keeps-accounts-of-unreadable-providers",
    },
    "the-accounts-tab-shows-the-problem": {
      title:
        "the app's Accounts tab still shows an account whose provider cannot be read, with the reason",
      invariant: "apps-host-shows-accounts-of-unreadable-providers",
    },
  },
} as const satisfies TestFile;
