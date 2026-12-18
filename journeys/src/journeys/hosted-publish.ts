import type { Journey } from "../contracts/journey.ts";

const cloud = {
  feature: "publishing.publish",
  surface: "cloud-web",
  instance: "cloud",
  person: "signed-in",
} as const;

export const publish = {
  ...cloud,
  id: "hosted-publish.publish",
  title: "Publish an app on Cloud under the organisation's scope, and see it listed",
  proves: ["publishing.publish/publish-commit", "publishing.publish/listing-preview"],
  checkpoints: [
    {
      id: "listing",
      behavior: "publishing.publish/publish-commit",
      caption: "Publish shows the app's listing under its package name",
    },
    {
      id: "listing-preview",
      behavior: "publishing.publish/listing-preview",
      caption:
        "Publish previews the Explore listing, lists what it lacks and offers a prompt for your agent",
    },
    {
      id: "published",
      behavior: "publishing.publish/publish-commit",
      caption: "Publishing says the app is published",
    },
  ],
} as const satisfies Journey;

export const fix = {
  ...cloud,
  id: "hosted-publish.fix-first",
  title: "An app on Cloud with no package name says what to fix before it can be published",
  proves: ["publishing.publish/fix-before-publishing"],
  checkpoints: [
    {
      id: "fix",
      behavior: "publishing.publish/fix-before-publishing",
      caption: "Publish says to add a package name, and offers no Publish",
    },
  ],
} as const satisfies Journey;

export const reopenAfterFix = {
  ...cloud,
  id: "hosted-publish.reopen-after-fix",
  title: "Publish on Cloud shows an agent's fix when opened again, without reloading the page",
  proves: ["publishing.publish/reopen-shows-latest-files"],
  checkpoints: [
    {
      id: "before",
      behavior: "publishing.publish/reopen-shows-latest-files",
      caption: "Publish first says to add a package name",
    },
    {
      id: "after",
      behavior: "publishing.publish/reopen-shows-latest-files",
      caption: "Opened again after the agent adds the name, Publish shows the app's listing",
    },
  ],
} as const satisfies Journey;

export const otherScope = {
  ...cloud,
  id: "hosted-publish.other-scope",
  title: "A package name outside the organisation's scope is not published on Cloud",
  proves: ["publishing.publish/name-in-another-scope"],
  checkpoints: [
    {
      id: "scope",
      behavior: "publishing.publish/name-in-another-scope",
      caption: "Publish asks to update the publishing scope",
    },
  ],
} as const satisfies Journey;

export const membersRefused = {
  ...cloud,
  id: "hosted-publish.member-cloud",
  title: "A member of a Cloud organisation who is not an owner or admin cannot publish an app",
  proves: ["publishing.publish/only-admins-publish"],
  checkpoints: [
    {
      id: "member",
      behavior: "publishing.publish/only-admins-publish",
      caption: "Publish is disabled for the member, who is told only owners and admins publish",
    },
  ],
} as const satisfies Journey;
