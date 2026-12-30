import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.members",
  title: "Members",
  summary:
    "See the organization's members and their roles, invite people with a link, and remove members.",
  reaches: [
    ...hosted(
      ["Sidebar", "Settings", "Members", "Add member"],
      [orgRoute("/organization"), http("*", "/api/auth/*")],
    ),
    reach(
      "cloud-web",
      ["Sidebar", "Settings", "Members", "Member limit reached"],
      [orgApi("GET", "/billing/member-limit")],
    ),
  ],
  behaviors: [
    {
      id: "invite-by-link",
      outcome: "works",
      observed: "Add member creates an invitation link for a chosen role, Member or Admin.",
      proof: "The invitation is listed as pending until someone accepts it.",
    },
    {
      id: "revoke-invitation",
      outcome: "works",
      observed: "Revoke invitation cancels a pending invitation.",
      proof: "Opening the revoked link no longer joins the organization.",
    },
    {
      id: "remove-member",
      outcome: "works",
      observed: "Remove member takes a member out of the organization.",
      proof: "The member is no longer listed and can no longer open the organization.",
    },
    {
      id: "member-limit",
      outcome: "refuses",
      observed:
        "When the plan's member limit is reached, adding members is blocked with Member limit reached.",
      proof: "No new invitation is created until the plan changes.",
      surfaces: ["cloud-web"],
    },
    {
      id: "members-unavailable",
      outcome: "fails",
      observed:
        "When members cannot be loaded, the section says Members unavailable and offers Try again.",
      proof: "No member list is shown in place of the error.",
    },
  ],
};
