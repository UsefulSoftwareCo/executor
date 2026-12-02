import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "publishing.app-directory",
  title: "App directory",
  summary:
    "Browse and search published apps on the public website, and read each one's published source.",
  reaches: [
    reach(
      "marketing",
      [
        "Website",
        "Apps",
        "Search apps…",
        "A published app at /apps/scope/name",
        "Published source",
      ],
      [
        route("/apps"),
        route("/apps/detail"),
        http("GET", "/api/registry/apps"),
        http("GET", "/api/registry/source"),
        http("GET", "/api/registry/file"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "browse",
      outcome: "works",
      observed: "The directory lists published apps, and Search apps narrows them.",
      proof: "A newly published app appears in the list.",
    },
    {
      id: "read-source",
      outcome: "works",
      observed: "A published app's page lists its source files and shows a chosen file.",
      proof: "The files match the published commit.",
    },
    {
      id: "copy-link",
      outcome: "works",
      observed: "Copy link copies the address of a published app's page.",
      proof: "Opening the copied address shows the same app.",
    },
    {
      id: "unpublished-app",
      outcome: "refuses",
      observed:
        "The page of an unpublished or unknown app says App not found and links back to Apps.",
      proof: "No source files are shown.",
    },
  ],
};
