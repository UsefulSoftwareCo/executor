import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-removal",
  kind: "invariant",
  tests: {
    "carries-on-alone": {
      title:
        "a deletion whose caller left right after asking is finished by the app host, which tries a step that failed again",
      invariant: "apps-host-removal-carries-on",
    },
    "stopped-while-deleting": {
      title:
        "an app that is being deleted is listed as such, answers nobody, cannot be deployed or restored, and keeps its name until its files are gone",
      invariant: "apps-host-removal-stops-the-app",
    },
    "refuses-calls-from-the-start": {
      title:
        "a call that arrives after an app's deletion was asked for is refused, also before the first step of the deletion is done",
      invariant: "apps-host-removal-refuses-calls-at-once",
    },
    "unlinks-accounts-first": {
      title:
        "an app that is deleted with an account linked runs its unlink hook first, with a working credential, and only then stops",
      invariant: "apps-host-removal-unlinks-accounts-first",
    },
    "unlinks-after-a-restart": {
      title:
        "an unlink hook that was due when the app host restarted still runs before the app is removed",
      invariant: "apps-host-removal-resumes-unlinks",
    },
    "removes-an-app-whose-unlink-fails-or-hangs": {
      title:
        "an app whose unlink hook fails gets past it within 10 seconds, one whose hook does not answer within 50 seconds, and both are then removed",
      invariant: "apps-host-removal-outlasts-a-stuck-unlink",
    },
    "survives-a-restart": {
      title: "a deletion that was under way when the app host restarted is finished after it",
      invariant: "apps-host-removal-survives-restart",
    },
    "finished-beside-an-older-host": {
      title:
        "an app whose host still runs the version that removes an app in one go leaves the list once that host has answered",
      invariant: "apps-host-removal-beside-older-host",
    },
    "late-after-an-hour-or-six-failures": {
      title:
        "a deletion counts as late once it has run for an hour or failed six times, and not before",
      invariant: "apps-host-removal-reports-late",
    },
  },
} as const satisfies TestFile;
