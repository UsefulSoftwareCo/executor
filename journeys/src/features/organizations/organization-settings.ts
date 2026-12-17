import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.organization-settings",
  title: "Organization settings",
  summary:
    "Change the organization's name, the handle in its URL, and its icon, or archive the organization.",
  reaches: [
    ...hosted(
      [
        "Sidebar",
        "Settings",
        "Organization name, Organization URL, Organization icon, Archive organization",
      ],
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
    {
      id: "archive",
      outcome: "works",
      observed:
        "An owner archiving the organization, after confirming, sees an archived banner on every page; the organization leaves the organization menu and the command bar.",
      proof: "The banner names the organization as archived and the menu no longer lists it.",
    },
    {
      id: "unarchive",
      outcome: "works",
      observed:
        "An owner unarchiving an archived organization removes the banner and the organization returns to the organization menu.",
      proof: "The banner is gone and the menu lists the organization again.",
    },
    {
      id: "archive-owner-only",
      outcome: "refuses",
      observed:
        "Someone who is not an owner is told that only an organization owner can archive or unarchive the organization.",
      proof: "The organization stays as it was, with no archived banner.",
    },
  ],
};
