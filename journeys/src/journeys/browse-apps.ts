import type { Journey } from "../contracts/journey.ts";

import { randomlyOrdered } from "../contracts/listings.ts";

const [appCards] = randomlyOrdered;

export const web = {
  id: "browse-apps.web",
  feature: "apps.browse-apps",
  surface: "local-web",
  title: "The Apps page lists apps and searches them",
  instance: "local",
  proves: ["apps.browse-apps/list", "apps.browse-apps/search"],
  checkpoints: [
    {
      id: "listed",
      behavior: "apps.browse-apps/list",
      caption: "The Apps page lists the built-in app",
    },
    {
      id: "added",
      behavior: "apps.browse-apps/list",
      caption: "An app added from the CLI is listed",
      unordered: appCards,
    },
    { id: "narrowed", behavior: "apps.browse-apps/search", caption: "Search narrows the list" },
    {
      id: "no-match",
      behavior: "apps.browse-apps/search",
      caption: "Search with no match says so",
    },
    {
      id: "cleared",
      behavior: "apps.browse-apps/search",
      caption: "Clearing search restores the list",
      unordered: appCards,
    },
  ],
} as const satisfies Journey;

export const views = {
  id: "browse-apps.views",
  feature: "apps.browse-apps",
  surface: "local-web",
  title: "The Apps page starts as a List and remembers a choice of Cards",
  instance: "local",
  proves: ["apps.browse-apps/views"],
  checkpoints: [
    { id: "list", behavior: "apps.browse-apps/views", caption: "Apps start in the List view" },
    { id: "cards", behavior: "apps.browse-apps/views", caption: "Cards is chosen" },
    {
      id: "remembered",
      behavior: "apps.browse-apps/views",
      caption: "Cards is still chosen after a reload",
    },
  ],
} as const satisfies Journey;

export const cli = {
  id: "browse-apps.cli",
  feature: "apps.browse-apps",
  surface: "cli",
  title: "executor apps list prints apps, new ones included, with ids other commands accept",
  instance: "local",
  proves: ["apps.browse-apps/list", "apps.browse-apps/cli-list"],
  checkpoints: [],
} as const satisfies Journey;
