import { onBoth } from "./hosted-pair.ts";

export const connect = onBoth({
  prefix: "hosted-connect-account",
  name: "connect",
  feature: "accounts.connect-account",
  selfHostBuildsApps: true,
  title: (product) =>
    `On ${product}, the setup guide, a validated token and Continue connect an account to an app`,
  proves: [
    "accounts.connect-account/setup-guide",
    "accounts.connect-account/validate-credentials",
    "accounts.connect-account/connect-with-fields",
  ],
  checkpoints: [
    {
      id: "guide",
      behavior: "accounts.connect-account/setup-guide",
      caption: "The form shows the app's own setup guide",
    },
    {
      id: "valid",
      behavior: "accounts.connect-account/validate-credentials",
      caption: "A token the service accepts shows Valid credentials",
    },
    {
      id: "connected",
      behavior: "accounts.connect-account/connect-with-fields",
      caption: "Continue connects the account and offers to name it",
    },
    {
      id: "linked",
      behavior: "accounts.connect-account/connect-with-fields",
      caption: "The app's Accounts tab shows the account under its requirement",
    },
    {
      id: "tools",
      behavior: "accounts.connect-account/connect-with-fields",
      caption: "The app's tools load",
    },
  ],
});

export const rejected = onBoth({
  prefix: "hosted-connect-account",
  name: "rejected",
  feature: "accounts.connect-account",
  selfHostBuildsApps: true,
  title: (product) => `On ${product}, a token the service rejects is reported and nothing is saved`,
  proves: ["accounts.connect-account/rejected-credentials"],
  checkpoints: [
    {
      id: "rejected",
      behavior: "accounts.connect-account/rejected-credentials",
      caption: "The form reports the rejection with a fix prompt to copy",
    },
    {
      id: "unsaved",
      behavior: "accounts.connect-account/rejected-credentials",
      caption: "Closing the form leaves the app still needing an account",
    },
  ],
});

export const name = onBoth({
  prefix: "hosted-connect-account",
  name: "name",
  feature: "accounts.connect-account",
  selfHostBuildsApps: true,
  title: (product) => `On ${product}, a newly connected account can be named`,
  proves: ["accounts.connect-account/name-account"],
  checkpoints: [
    {
      id: "naming",
      behavior: "accounts.connect-account/name-account",
      caption: "Name this account takes a label",
    },
    {
      id: "named",
      behavior: "accounts.connect-account/name-account",
      caption: "The app's Accounts tab shows the label",
    },
  ],
});
