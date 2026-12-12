import { AccountScope, AppId } from "@executor-js/sdk/core";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import { Schema } from "effect";

const relinking =
  "Read the app's account requirements and their scopes with appAccounts.appList or appAccounts.userList, and the accounts a requirement takes with appAccounts.appGet or appAccounts.userGet. Link only accounts of the provider the requirement names, in the requirement's own scope. Do not change the app's requirements to fit an account.";

const mismatch = {
  requirement: {
    title: "This app has no such account requirement here",
    description: (scope: AccountScope) =>
      scope === "app"
        ? "The app's active version doesn't declare this requirement as one of its own, linked for everyone."
        : "The app's active version doesn't declare this requirement as one each member links for themselves.",
    action: (scope: AccountScope) =>
      scope === "app"
        ? "Link the account to one of the app's own requirements, or link it for yourself if the requirement is a user one."
        : "Link the account to one of the requirements each member links, or ask someone who can edit the app to link it for everyone.",
    instructions: relinking,
  },
  provider: {
    title: "This requirement uses another kind of account",
    description: () => "The account's provider is not the one this requirement uses.",
    action: () =>
      "Link an account from the provider this requirement names, or connect one for it.",
    instructions: relinking,
  },
  subject_account: {
    title: "App-wide accounts cannot exchange tokens from another account",
    description: () =>
      "On-Behalf-Of methods that exchange a token from another connected account can only be used for user-scoped requirements, not app-wide requirements.",
    action: () => "For an app-wide requirement, use a method that signs in on its own.",
    instructions:
      "Do not link or connect an account-sourced On-Behalf-Of method to a Hosted app-scoped requirement. Move the requirement to user scope, or use an authentication method that does not use a subject account.",
  },
} as const;

export const RequirementMismatch = UserFacingError.define({
  tag: "RequirementMismatch",
  status: 422,
  fields: {
    app: AppId,
    requirement: Schema.String,
    scope: AccountScope,
    reason: Schema.Literals(["requirement", "provider", "subject_account"]),
  },
  recorded: ({ scope, reason }) =>
    `The account cannot be linked to this ${scope} requirement: ${reason}`,
  presentation: ({ scope, reason }) => ({
    title: mismatch[reason].title,
    description: mismatch[reason].description(scope),
    recovery: {
      action: mismatch[reason].action(scope),
      instructions: mismatch[reason].instructions,
    },
  }),
});
export type RequirementMismatch = typeof RequirementMismatch.Type;
