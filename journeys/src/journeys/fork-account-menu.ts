import { onBoth } from "./hosted-pair.ts";

export const accountMenu = onBoth({
  prefix: "fork-account-menu",
  name: "items",
  feature: "profile.fork-account-menu",
  title: (product) =>
    `On ${product}, the account menu lists Account settings once beside Theme and Sign out, and Account settings opens your profile`,
  proves: ["profile.fork-account-menu/menu-items"],
  checkpoints: [
    {
      id: "opened",
      behavior: "profile.fork-account-menu/menu-items",
      caption: "The account menu lists Account settings once, Theme and Sign out",
    },
    {
      id: "settings",
      behavior: "profile.fork-account-menu/menu-items",
      caption: "Account settings opens your profile",
    },
  ],
});
