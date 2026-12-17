import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.organization-settings",
  title: "Organization settings",
  summary: "Change the organization's name, the handle in its URL, and its icon.",
  reaches: [
    ...hosted(
      ["Sidebar", "Settings", "Organization name, Organization URL, Organization icon"],
      [
        orgRoute("/settings"),
        orgApi("POST", "/icon"),
        orgApi("GET", "/icons/:key"),
        orgApi("PUT", "/archive"),
        orgApi("DELETE", "/archive"),
        http("*", "/api/auth/*"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "rename",
      outcome: "works",
      observed: "Saving a new organization name shows Saved.",
      proof: "The organization switcher shows the new name after a reload.",
    },
    {
      id: "change-url",
      outcome: "works",
      observed: "Changing the organization URL replaces the organization's address.",
      proof: "Pages load under the new handle after the change.",
    },
    {
      id: "invalid-handle-refused",
      outcome: "refuses",
      observed:
        "A handle with characters other than lowercase letters, numbers and hyphens is refused.",
      proof: "The organization's address does not change.",
    },
    {
      id: "upload-icon",
      outcome: "works",
      observed: "Uploading an image sets the organization icon, and Remove icon clears it.",
      proof: "The organization menu shows the new icon after a reload.",
    },
  ],
};
