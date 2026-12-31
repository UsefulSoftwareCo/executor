import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-cli-chunks",
  kind: "invariant",
  tests: {
    "missing-chunk-is-refused": {
      title:
        "a compiled executable that lacks code one of its commands loads is refused, and starting that code from it fails, while the intact one loads every chunk",
      invariant: "release-cli-holds-every-chunk",
    },
    "cut-chunk-is-refused": {
      title: "a compiled executable in which one command's code ends early is refused",
      invariant: "release-cli-holds-chunks-whole",
    },
    "chunk-that-is-not-precompiled-is-refused": {
      title: "a compiled executable in which one command's code is not precompiled is refused",
      invariant: "release-cli-holds-precompiled-code",
    },
    "unreachable-chunk-is-refused": {
      title:
        "a compiled executable whose commands ask for a chunk under another name than it has is refused",
      invariant: "release-cli-names-chunks-as-importers-do",
    },
    "unread-import-is-refused": {
      title:
        "a chunk loaded by an import() that the release checks cannot read stops the release and is not passed over",
      invariant: "release-cli-checks-pass-over-no-chunk",
    },
    "code-that-loads-itself-runs": {
      title:
        "a command whose code loads its own module on demand runs, and an executable in which such code calls a wrapper that Bun left out is refused",
      invariant: "release-cli-code-can-load-itself",
    },
    "values-are-compared-with-names": {
      title:
        "on-demand code that has a name its source has, but undefined under it, is refused with the name and both kinds",
      invariant: "release-cli-compares-values-of-on-demand-code",
    },
    "imports-without-cover-are-refused": {
      title:
        "an import() of a computed path, or with import attributes, stops the CLI's bundle with the module it names",
      invariant: "release-cli-bundles-only-imports-it-can-cover",
    },
  },
} as const satisfies TestFile;
