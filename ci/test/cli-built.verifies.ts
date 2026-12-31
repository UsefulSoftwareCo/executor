import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-cli-built",
  kind: "invariant",
  tests: {
    "on-demand-code-keeps-its-names": {
      title:
        "every import() in the built CLI gives each name the same import gives from source, npm packages in CommonJS included",
      invariant: "release-cli-keeps-the-names-of-on-demand-code",
    },
    "keys-survive-restart": {
      title:
        "the built CLI keeps a new data folder's keys in the OS key store, and starts again with them",
      invariant: "release-cli-keeps-its-keys-in-the-os-store",
    },
    "sign-ins-stay-in-the-key-store": {
      title:
        "the built CLI keeps a sign-in in the OS key store and in no file, uses it from there, and signs out of it",
      invariant: "release-cli-keeps-sign-ins-in-the-os-store",
    },
    "pages-load-after-the-install-moves": {
      title:
        "a server of the built CLI still answers with a full dashboard page when its install folder is moved away before the page's code loads",
      invariant: "release-cli-serves-pages-without-its-install-folder",
    },
  },
} as const satisfies TestFile;
