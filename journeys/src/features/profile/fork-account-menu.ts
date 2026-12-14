import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.fork-account-menu",
  title: "Account menu",
  summary:
    "Open the account menu at the bottom of the sidebar to reach Account settings, choose a theme or sign out.",
  reaches: [
    ...hosted(["Sidebar", "Account menu"], [route("/account/profile"), http("GET", "/api/viewer")]),
  ],
  behaviors: [
    {
      id: "menu-items",
      outcome: "works",
      observed:
        "The account menu shows your name and email, Account settings once, a Theme choice of System, Light and Dark, and Sign out.",
      proof: "Account settings opens your profile.",
      surfaces: ["cloud-web", "self-host-web"],
    },
  ],
};
