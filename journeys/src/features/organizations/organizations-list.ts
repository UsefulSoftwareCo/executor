import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.organizations-list",
  title: "All organizations",
  summary:
    "See every organization you belong to, split into Active and Archived, from the organization menu.",
  reaches: [
    reach(
      "cloud-web",
      ["Sidebar", "Organization switcher", "All organizations"],
      [route("/org"), http("GET", "/api/auth/organization/list")],
    ),
    reach(
      "self-host-web",
      ["Sidebar", "Organization switcher", "All organizations"],
      [route("/org")],
    ),
  ],
  behaviors: [
    {
      id: "list-active-and-archived",
      outcome: "works",
      observed:
        "The All organizations page lists your active organizations under Active and your archived organizations under Archived, each with an Open link to the organization.",
      proof:
        "An archived organization appears under Archived, not Active, and its Open link goes to the organization.",
    },
  ],
};
