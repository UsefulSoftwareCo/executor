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
