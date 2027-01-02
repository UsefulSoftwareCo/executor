import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-own-client",
  kind: "invariant",
  tests: {
    "a-needed-client-is-a-notice": {
      title:
        "an app that Executor's own sign-in can't serve asks for the person's OAuth client without showing an error",
      invariant: "connect-form-own-client-is-not-an-error",
    },
    "own-client-permissions-are-shown": {
      title:
        "after the form asks for the person's own OAuth client, or when a reconnect keeps one, it lists the permissions that client asks for",
      invariant: "connect-form-shows-own-client-permissions",
    },
    "unknown-permissions-are-not-listed": {
      title:
        "when Executor can't tell which OAuth client a reconnect uses, the form says that it can't tell in advance which permissions the service will ask for, instead of listing some",
      invariant: "connect-form-hides-unknown-permissions",
    },
    "a-saved-client-is-offered-first": {
      title:
        "a reconnect that needs the person's OAuth client puts their saved clients above the notice and says to choose one or create a new one",
      invariant: "connect-form-offers-a-saved-client",
    },
    "a-refused-client-is-an-error": {
      title: "a sign-in or an entered OAuth client that fails still shows its error",
      invariant: "connect-form-failed-client-is-an-error",
    },
  },
} as const satisfies TestFile;
