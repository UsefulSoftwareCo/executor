import type { Feature } from "../../contracts/feature.ts";
import { hosted, orgApi, orgRoute } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.app-access",
  title: "App access",
  summary:
    "Choose who in the organization can use a hosted app: only its creator, selected groups, or everyone in the organization.",
  reaches: [
    ...hosted(
      [
        "An app",
        "Settings",
        "Access: Private to the app creator, Selected groups, Everyone in the organization",
      ],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/access"),
        orgApi("PATCH", "/apps/:app/access"),
        orgApi("GET", "/resources"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "share-with-groups",
      outcome: "works",
      observed: "Choosing Selected groups and saving gives members of those groups use of the app.",
      proof:
        "A member of a chosen group sees the app on their Apps page and in their agent; others do not.",
    },
    {
      id: "share-with-everyone",
      outcome: "works",
      observed: "Choosing Everyone in the organization gives every member use of the app.",
      proof: "Every member sees the app on their Apps page.",
    },
    {
      id: "private",
      outcome: "works",
      observed: "Private to the app creator limits use of the app to the person who created it.",
      proof: "Other members no longer see the app.",
    },
    {
      id: "groups-required",
      outcome: "refuses",
      observed:
        "Saving Selected groups with no group chosen asks you to choose at least one group.",
      proof: "The previous access is kept.",
    },
    {
      id: "no-groups-yet",
      outcome: "works",
      observed: "With no groups, the page says No groups available and how to create one.",
      proof: "Only owners and admins are offered the link to create a group.",
    },
  ],
};
