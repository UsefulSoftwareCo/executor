import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.delete-account",
  title: "Delete account",
  summary:
    "Delete your Executor account permanently, after seeing what happens to each of your organizations.",
  reaches: [
    reach(
      "cloud-web",
      ["Account menu", "Account settings", "Profile", "Delete account", "Confirm your email"],
      [route("/account/profile"), http("GET", "/api/user/removal"), http("DELETE", "/api/user")],
    ),
  ],
  behaviors: [
    {
      id: "preview-effects",
      outcome: "works",
      observed:
        "The dialog lists each organization and whether it is deleted with you or you leave it and your personal accounts there are deleted.",
      proof: "The list matches your organizations and roles.",
    },
    {
      id: "delete-after-confirming-email",
      outcome: "works",
      observed: "Typing your email to confirm deletes the account and signs you out everywhere.",
      proof: "Every browser that was signed in as you shows the sign-in page.",
    },
    {
      id: "sole-owner-blocks",
      outcome: "refuses",
      observed:
        "When you are the only owner of an organization with other members, you are told to delete that organization first.",
      proof: "The account still exists.",
    },
    {
      id: "preview-fails",
      outcome: "fails",
      observed:
        "When the effects cannot be checked, the dialog says so and the account cannot be deleted.",
      proof: "The account still exists.",
    },
  ],
};
