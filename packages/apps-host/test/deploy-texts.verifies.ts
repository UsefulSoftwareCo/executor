import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-deploy-texts",
  kind: "invariant",
  tests: {
    "an-unfinished-build-is-checked-first": {
      title:
        "a build that ran into a time limit says to check what the deploy did, not to deploy again",
      invariant: "apps-host-unfinished-build-checked-first",
    },
    "an-unfinished-load-is-checked-first": {
      title:
        "an app that does not finish loading in time is not called undeployed, and the answer says to check first",
      invariant: "apps-host-unfinished-load-checked-first",
    },
    "migrations-without-an-answer-may-be-live": {
      title:
        "when the app host stops answering after the migrations ran, the answer says that the new version may be live",
      invariant: "apps-host-migrated-without-answer-may-be-live",
    },
    "a-stopped-deploy-with-migrations-may-be-live": {
      title:
        "the record of a deploy that stopped after its migrations says that its version may be live",
      invariant: "apps-host-stopped-deploy-may-be-live",
    },
    "a-stopped-deploy-is-not-called-unchanged": {
      title:
        "when the app host stops while a migration runs, the app's record says that the migrations may have run and the version may be live, and not that nothing changed",
      invariant: "apps-host-stopped-deploy-may-have-migrated",
    },
    "unread-setup-help-promises-nothing": {
      title: "a deploy whose setup help could not be checked does not say that nothing was saved",
      invariant: "apps-host-unread-help-promises-nothing",
    },
    "a-database-ahead-may-have-its-version-live": {
      title:
        "the API's description of migrations a stopped deploy ran says that the deployed version may be live",
      invariant: "apps-host-database-ahead-may-be-live",
    },
    "a-database-ahead-is-not-called-older-code": {
      title:
        "after a deploy that stopped with its migrations run, the app's health says that the new version may be live, and not that the running source lacks them",
      invariant: "apps-host-database-ahead-message",
    },
    "a-long-list-of-migrations-keeps-the-warning": {
      title:
        "a stopped deploy that ran many migrations still says that the new version may be live, where the app's record is cut off",
      invariant: "apps-host-stopped-deploy-warning-first",
    },
  },
} as const satisfies TestFile;
