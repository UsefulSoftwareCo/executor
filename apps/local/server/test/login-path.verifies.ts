import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-login-path",
  kind: "invariant",
  tests: {
    "only-an-answer-is-kept": {
      title:
        "the login shell's PATH is added and kept, and a shell that fails, says nothing or only part of it leaves the ordinary PATH and is asked again",
      invariant: "login-shell-path-is-kept-only-when-answered",
    },
    "a-hanging-shell-is-ended": {
      title:
        "a login shell that does not answer in time leaves the ordinary PATH, is asked again only after a pause, and its process group is ended",
      invariant: "login-shell-that-hangs-is-ended",
    },
  },
} as const satisfies TestFile;
