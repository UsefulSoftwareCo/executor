import { onBoth } from "./hosted-pair.ts";

export const fromLink = onBoth({
  prefix: "hosted-account-link",
  name: "connect",
  feature: "accounts.connect-from-link",
  title: (product) =>
    `On ${product}, opening the account link an agent asks for shows the app's account form, and saving connects the account the next call uses`,
  selfHostBuildsApps: true,
  proves: ["accounts.connect-from-link/connect-from-link"],
  checkpoints: [
    {
      id: "form",
      behavior: "accounts.connect-from-link/connect-from-link",
      caption: "The link opens the account form for Notebook",
    },
    {
      id: "connected",
      behavior: "accounts.connect-from-link/connect-from-link",
      caption: "Saving a working token says the service is connected",
    },
  ],
});

export const otherUser = onBoth({
  prefix: "hosted-account-link",
  name: "other-user",
  feature: "accounts.connect-oauth",
  title: (product) =>
    `On ${product}, returning from a sign-in another person started says to sign in as them, and adds no account`,
  selfHostBuildsApps: true,
  extra: { provider: "github" },
  proves: ["accounts.connect-oauth/another-user-started-it"],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.connect-oauth/another-user-started-it",
      caption: "The return says to sign in as the person who started it and open the link again",
    },
    {
      id: "member-none",
      behavior: "accounts.connect-oauth/another-user-started-it",
      caption: "The person who came back has no Vault account",
    },
  ],
});
