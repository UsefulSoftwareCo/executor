import type { Feature } from "../../contracts/feature.ts";
import { http, orgApi, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.restore-organization",
  title: "Restore a deleted organization",
  summary:
    "Where Cloud keeps deleted organizations for 14 days, an owner restores one or erases it early.",
  reaches: [
    reach(
      "cloud-web",
      ["Account menu", "Account settings", "Profile", "Deleted organizations"],
      [
        route("/account/profile"),
        orgApi("POST", "/hold"),
        http("GET", "/api/user/deleted-organizations"),
        http("POST", "/api/user/deleted-organizations/:organization/restore"),
        http("DELETE", "/api/user/deleted-organizations/:organization"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "restore",
      outcome: "works",
      observed:
        "Before confirming, the owner reads for how long the organization can be restored. The profile then lists it with the time it can be restored until, and Restore opens it again.",
      proof: "The organization is one of yours again and no longer listed as deleted.",
    },
    {
      id: "erase-early",
      outcome: "works",
      observed:
        "Typing the organization URL to confirm erases a deleted organization without waiting for its date.",
      proof: "The organization is no longer listed, so it can't be restored.",
    },
  ],
};
