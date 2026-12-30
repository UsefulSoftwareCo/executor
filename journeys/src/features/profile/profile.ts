import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.profile",
  title: "Profile",
  summary:
    "See and change your name, see your sign-in email, and list the organizations you belong to.",
  reaches: [
    ...hosted(
      ["Account menu", "Account settings", "Profile"],
      [
        route("/account"),
        route("/account/profile"),
        http("GET", "/api/viewer"),
        http("*", "/api/auth/*"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "change-name",
      outcome: "works",
      observed:
        "Saving a new name shows Saved; the name is shown to members of your organizations.",
      proof: "The account menu shows the new name after a reload.",
    },
    {
      id: "organizations-listed",
      outcome: "works",
      observed:
        "Your organizations lists every organization you belong to, with Create one when there are none.",
      proof: "Each listed organization opens from the switcher.",
    },
    {
      id: "organizations-unavailable",
      outcome: "fails",
      observed:
        "When the organizations cannot be loaded, the page says Could not load your organizations and offers Retry.",
      proof: "The profile fields stay usable.",
    },
  ],
};
