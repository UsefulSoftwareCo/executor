import { onBoth } from "./hosted-pair.ts";

export const editors = onBoth({
  prefix: "hosted-app-accounts",
  name: "editors",
  feature: "accounts.app-accounts",
  selfHostBuildsApps: true,
  title: (product) => `On ${product}, a member who cannot edit an app cannot link its app account`,
  proves: ["accounts.app-accounts/only-editors-link-app-accounts"],
  checkpoints: [
    {
      id: "refused",
      behavior: "accounts.app-accounts/only-editors-link-app-accounts",
      caption: "App accounts says people who can edit the app can add one",
    },
  ],
});

export const credentials = onBoth({
  prefix: "hosted-app-accounts",
  name: "credentials",
  feature: "accounts.app-accounts",
  selfHostBuildsApps: true,
  title: (product) =>
    `On ${product}, Update credentials on a linked account starts from its saved URL and an empty secret`,
  proves: ["accounts.app-accounts/update-credentials-keeps-plain-fields"],
  checkpoints: [
    {
      id: "prefilled",
      behavior: "accounts.app-accounts/update-credentials-keeps-plain-fields",
      caption: "The form shows the saved deployment URL and leaves the deploy key empty",
    },
  ],
});
