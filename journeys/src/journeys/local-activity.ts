import type { Journey } from "../contracts/journey.ts";

const feature = "activity.tool-calls";

export const empty = {
  id: "local-activity.empty",
  feature,
  surface: "local-web",
  title: "Activity on Local offers to connect an agent until the first call",
  instance: "local",
  agent: "browser",
  proves: ["activity.tool-calls/empty", "activity.tool-calls/list"],
  checkpoints: [
    {
      id: "empty",
      behavior: "activity.tool-calls/empty",
      caption: "With no calls yet, Activity offers Connect an agent",
    },
    {
      id: "listed",
      behavior: "activity.tool-calls/list",
      caption: "An agent's call is listed with its tool, app, caller and status",
    },
  ],
} as const satisfies Journey;

export const statuses = {
  id: "local-activity.statuses",
  feature,
  surface: "local-web",
  title: "Activity on Local marks failed and declined calls",
  instance: "local",
  agent: "browser",
  proves: ["activity.tool-calls/statuses"],
  checkpoints: [
    {
      id: "statuses",
      behavior: "activity.tool-calls/statuses",
      caption: "A failed call says Failed and a declined one says Denied",
    },
  ],
} as const satisfies Journey;

export const filter = {
  id: "local-activity.filter",
  feature,
  surface: "local-web",
  title: "Filter Local's Activity by app, clear the filter, then filter by kind",
  instance: "local",
  agent: "browser",
  proves: ["activity.tool-calls/filter-local"],
  checkpoints: [
    {
      id: "filtered",
      behavior: "activity.tool-calls/filter-local",
      caption: "Filtering by an app lists only that app's calls",
    },
    {
      id: "cleared",
      behavior: "activity.tool-calls/filter-local",
      caption: "Clear filters lists every call again",
    },
    {
      id: "by-kind",
      behavior: "activity.tool-calls/filter-local",
      caption: "Filtering by kind lists only the calls that can make changes",
    },
    {
      id: "reads-only",
      behavior: "activity.tool-calls/filter-local",
      caption: "Choosing Reads only lists only the calls that read",
    },
    {
      id: "not-recorded",
      behavior: "activity.tool-calls/filter-local",
      caption: "Choosing Not recorded lists only the call logged without a kind",
    },
  ],
} as const satisfies Journey;

export const loadMore = {
  id: "local-activity.load-more",
  feature,
  surface: "local-web",
  title: "Load more on Local's Activity adds the older calls",
  instance: "local",
  agent: "browser",
  proves: ["activity.tool-calls/load-more"],
  checkpoints: [
    {
      id: "first-page",
      behavior: "activity.tool-calls/load-more",
      caption: "Activity shows the first page of calls and offers Load more",
    },
    {
      id: "all",
      behavior: "activity.tool-calls/load-more",
      caption: "Load more adds the older calls, none repeated",
    },
  ],
} as const satisfies Journey;
