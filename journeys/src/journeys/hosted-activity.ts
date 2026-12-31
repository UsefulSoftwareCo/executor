import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-activity";
const feature = "activity.tool-calls";

export const empty = onBoth({
  prefix,
  name: "empty",
  selfHostBuildsApps: true,
  feature,
  title: (product) => `Activity on ${product} offers to connect an agent until the first call`,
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
});

export const statuses = onBoth({
  prefix,
  name: "statuses",
  selfHostBuildsApps: true,
  feature,
  title: (product) => `Activity on ${product} marks failed and declined calls`,
  proves: ["activity.tool-calls/statuses"],
  checkpoints: [
    {
      id: "statuses",
      behavior: "activity.tool-calls/statuses",
      caption: "A failed call says Failed and a declined one says Denied",
    },
  ],
});

export const filter = onBoth({
  prefix,
  name: "filter",
  selfHostBuildsApps: true,
  feature,
  title: (product) => `Filter ${product}'s Activity by app, clear the filter, then filter by kind`,
  proves: ["activity.tool-calls/filter"],
  checkpoints: [
    {
      id: "filtered",
      behavior: "activity.tool-calls/filter",
      caption: "Filtering by an app lists only that app's calls",
    },
    {
      id: "cleared",
      behavior: "activity.tool-calls/filter",
      caption: "Clear filters lists every call again",
    },
    {
      id: "by-kind",
      behavior: "activity.tool-calls/filter",
      caption: "Filtering by kind lists only the calls that can make changes",
    },
    {
      id: "reads-only",
      behavior: "activity.tool-calls/filter",
      caption: "Choosing Reads only lists only the calls that read",
    },
    {
      id: "not-recorded",
      behavior: "activity.tool-calls/filter",
      caption: "Choosing Not recorded lists only the call logged without a kind",
    },
  ],
});

export const loadMore = onBoth({
  prefix,
  name: "load-more",
  selfHostBuildsApps: true,
  feature,
  title: (product) => `Load more on ${product}'s Activity adds the older calls`,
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
});
