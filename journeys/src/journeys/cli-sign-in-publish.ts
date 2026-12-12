import type { Journey } from "../contracts/journey.ts";

const signedInOnCloud = {
  surface: "cli",
  browser: "cloud-web",
  instance: "cloud",
  person: "signed-in",
  checkpoints: [],
} as const;

export const publishCloud = {
  ...signedInOnCloud,
  id: "cli-sign-in.publish-cloud",
  feature: "publishing.publish",
  title:
    "Signed in to Cloud, executor apps publish lists the app as yours, and unpublish removes it",
  proves: ["publishing.publish/publish-commit", "publishing.publish/unpublish"],
} as const satisfies Journey;

export const publishRefusedCloud = {
  ...signedInOnCloud,
  id: "cli-sign-in.publish-refused-cloud",
  feature: "publishing.publish",
  title:
    "Signed in to Cloud, executor apps publish refuses an app with no package name or a name outside the organisation's scope",
  proves: ["publishing.publish/fix-before-publishing", "publishing.publish/name-in-another-scope"],
} as const satisfies Journey;

export const installCloud = {
  ...signedInOnCloud,
  id: "cli-sign-in.install-cloud",
  feature: "publishing.install-published",
  title:
    "Signed in to Cloud, executor apps install copies a published app, which keeps its version when the listing changes",
  proves: [
    "publishing.install-published/install",
    "publishing.install-published/upstream-changes-do-not-follow",
  ],
} as const satisfies Journey;

export const signedPackageCloud = {
  ...signedInOnCloud,
  id: "cli-sign-in.signed-package-cloud",
  feature: "publishing.signed-packages",
  title:
    "Signed in to Cloud, the CLI shows the publisher's DID and handle, refuses an executor.community claim, and names an oversized skill file on signed publish",
  proves: [
    "publishing.signed-packages/publisher-identity",
    "publishing.signed-packages/invalid-domain",
    "publishing.signed-packages/skill-listing-limit",
  ],
} as const satisfies Journey;
