import type { Feature } from "../../contracts/feature.ts";
import { orgApi, orgRoute, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.delete-organization",
  title: "Delete organization",
  summary: "An owner deletes the organization and everything it owns.",
  reaches: [
    reach(
      "cloud-web",
      ["Sidebar", "Settings", "Delete organization", "Confirm organization URL"],
      [orgRoute("/organization"), orgApi("GET", "/removal"), orgApi("DELETE", "")],
    ),
  ],
  behaviors: [
    {
      id: "delete-after-confirming-url",
      outcome: "works",
      observed:
        "Typing the organization URL to confirm deletes the organization, after a warning that this cannot be undone.",
      proof:
        "The organization is gone from the switcher, and its address says it does not exist or you do not have access.",
    },
    {
      id: "only-owner",
      outcome: "refuses",
      observed:
        "Someone who is not an owner is told that only an organization owner can delete the organization.",
      proof: "The organization and its apps remain.",
    },
  ],
};
