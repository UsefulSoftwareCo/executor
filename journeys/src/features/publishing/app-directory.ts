import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "publishing.app-directory",
  title: "App directory",
  summary: "Browse and search published apps on the public website and view each app's overview.",
  reaches: [
    reach(
      "marketing",
      [
        "Website",
        "Explore",
        "Search apps…",
        "A published app at /explore/scope/name",
        "About this app",
        "A publisher's profile at /explore/handle",
      ],
      [
        route("/explore"),
        route("/explore/detail"),
        route("/explore/profile"),
        http("GET", "/api/registry/apps"),
        http("GET", "/api/registry/source"),
        http("GET", "/api/registry/file"),
        http("GET", "/api/registry/catalog-readme"),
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
      id: "catalog-templates",
      outcome: "works",
      observed:
        "Explore also lists every template in Executor's app catalog under @executor, after Executor's own and community apps unless a search names it, each with its catalog icon, its README and an install prompt naming its catalog entry; a template published as a real app is listed once, as that app.",
      proof:
        "A catalog template's page shows the README from its catalog source, and its install prompt names apps.install with its entry.",
    },
    {
      id: "read-source",
      outcome: "works",
      observed:
        "A published app’s page shows its overview and README. For a skill pack it lists all supported skills and companion files from the published version and opens their contents.",
      proof:
        "The overview matches the published commit. The last skill and file are readable even in packs with more than 64 skills or companions.",
    },
    {
      id: "canonical-url",
      outcome: "works",
      observed:
        "Short bare-scope, @-prefixed, mixed-case, trailing-slash, and legacy /apps URLs permanently redirect to the canonical /explore listing address with query parameters preserved, and missing listings advertise the requested address instead of /explore/detail.",
      proof:
        "GET and HEAD requests redirect non-canonical URLs with 308 to the canonical listing path.",
    },
    {
      id: "preview-card",
      outcome: "works",
      observed:
        "Published app pages carry per-app Open Graph and Twitter card metadata and serve a 2400x1260 PNG preview card at both canonical and short or @-prefixed og.png paths.",
      proof: "Canonical page metadata names the app and links to its versioned og.png card.",
    },
    {
      id: "publisher-profile",
      outcome: "works",
      observed:
        "/explore/<handle> shows a publisher's avatar, @handle, count of published apps and every app published under that handle in Explore's order, with Search apps for publishers of more than 12; each app page's @handle links to it, and short, @-prefixed, mixed-case and legacy /apps profile URLs redirect to it.",
      proof:
        "The profile page's head names @handle — Executor Explore and links to its og.png card, and its first page of apps arrives with the page.",
    },
    {
      id: "unknown-publisher",
      outcome: "refuses",
      observed:
        "The profile of a handle with no published apps answers 404 and says Publisher not found with a link back to Explore.",
      proof: "No apps are listed.",
    },
    {
      id: "unpublished-app",
      outcome: "refuses",
      observed:
        "The page of an unpublished or unknown app says App not found and links back to Explore.",
      proof: "No source files are shown.",
    },
  ],
};
