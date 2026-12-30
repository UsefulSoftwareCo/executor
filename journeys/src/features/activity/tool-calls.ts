import type { Feature } from "../../contracts/feature.ts";
import {
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "activity.tool-calls",
  title: "Activity",
  summary:
    "Look through the tool calls made through Executor: who made them, through which agent and app, and how each ended.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Activity", "Filters"],
      [
        route("/activity"),
        http("GET", "/dashboard/api/tool-calls"),
        http("GET", "/dashboard/api/tool-calls/filters"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Activity", "Filters"],
      [orgRoute("/activity"), orgApi("GET", "/tool-calls"), orgApi("GET", "/tool-calls/filters")],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/tool-calls"), orgApi("GET", "/tool-calls/filters")],
    ),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "Activity lists tool calls with the tool, app, who called it, when it started, how long it took, and its status.",
      proof: "A call made by an agent appears at the top with status Succeeded or Failed.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "filter",
      outcome: "works",
      observed:
        "Filters by Member, App, Kind, Status, Agent, Connection and Time range narrow the list; Clear filters restores it.",
      proof: "Every listed call matches the chosen filters.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "filter-local",
      outcome: "works",
      observed:
        "On Local, filters by App, Kind, Status, Agent, Connection and Time range narrow the list; Clear filters restores it. Local has one person, so there is no Member filter.",
      proof: "Every listed call matches the chosen filters.",
      surfaces: ["local-web"],
    },
    {
      id: "statuses",
      outcome: "works",
      observed: "Each call shows Succeeded, Failed, Needs approval, Denied or Expired.",
      proof: "A declined approval appears as Denied.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "find-by-reference",
      outcome: "works",
      observed:
        "Searching for a call reference from the tool runner shows that call; filters do not apply to a reference.",
      proof: "The call shown has the copied reference.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "load-more",
      outcome: "works",
      observed: "Load more tool calls adds older calls to the list.",
      proof: "No call repeats after loading more.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "keep-looking",
      outcome: "works",
      observed:
        "When a search or filter has too many calls to go through at once, the list shows what it found, says how far back it searched, and keeps looking further back by itself, even when nothing has matched yet. Stop ends that at once, and it rests by itself after 50 more matches or about two minutes, saying how far back it got.",
      proof:
        "Keep looking continues from where it stopped, until the page says no tool calls, or no older ones, match.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "empty",
      outcome: "works",
      observed: "With no calls yet, the page offers Connect an agent.",
      proof: "The first agent call replaces the empty state.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "api-list",
      outcome: "works",
      observed:
        "With a token, the organization's tool calls are listed the same way the Activity page lists them.",
      proof: "A call made over MCP appears in the list.",
      surfaces: ["cloud-api", "self-host-api"],
    },
  ],
};
