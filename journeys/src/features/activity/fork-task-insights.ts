import type { Feature } from "../../contracts/feature.ts";
import { hosted, hostedApi, orgApi, orgRoute, reach, tool } from "../../implementation/build.ts";

const settings = [
  orgApi("GET", "/task-insights-settings"),
  orgApi("PUT", "/task-insights-settings"),
] as const;

export const feature: Feature = {
  id: "activity.fork-task-insights",
  title: "Tasks",
  summary:
    "See what agents did for each task, call by call, with masked arguments and responses, and choose what is recorded and for how long.",
  reaches: [
    ...hosted(
      ["Sidebar", "Tasks", "A task"],
      [orgRoute("/tasks"), orgApi("GET", "/tasks"), orgApi("GET", "/tasks/detail")],
    ),
    ...hosted(["Sidebar", "Settings", "Task insights"], [orgRoute("/settings"), ...settings]),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("GET", "/tasks"), orgApi("GET", "/tasks/detail"), ...settings],
    ),
    reach(
      "mcp",
      ["Send the same task ID with each call or execute"],
      [tool("call"), tool("execute")],
    ),
  ],
  behaviors: [
    {
      id: "list",
      outcome: "works",
      observed:
        "Tasks lists tool calls grouped by task, newest first, with the apps used, the calls, failures, total duration and last call, over 24 hours, 7 days or 30 days.",
      proof: "Calls an agent made with the same task ID appear as one task.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "without-task-id",
      outcome: "works",
      observed:
        "Calls made without a task ID are grouped by their MCP session or run and marked as a session or run without a task ID.",
      proof: "A session's calls appear as one row marked Session without a task ID.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "detail",
      outcome: "works",
      observed:
        "Opening a task shows its tool calls in the order they were made, each with its outcome, duration, session, run, and its masked arguments and response.",
      proof: "The calls listed match the calls the agent made for that task.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "masked",
      outcome: "works",
      observed:
        "Credentials, and values under the organization's extra names to mask, are hidden in the arguments and responses a task shows.",
      proof: "No secret value sent in a call's arguments appears in the task.",
      surfaces: ["cloud-web", "self-host-web", "cloud-api", "self-host-api"],
    },
    {
      id: "linked-files",
      outcome: "works",
      observed:
        "A file a call names links to its preview on the Files page while the file exists, and is marked expired or deleted after.",
      proof: "Following the link opens that file's preview.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "members-refused",
      outcome: "refuses",
      observed:
        "A member who is not an owner or admin is told that only organization owners and admins can view tasks.",
      proof: "No task is shown to that member.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "recording-settings",
      outcome: "works",
      observed:
        "In organization settings, Task insights turns recording of tool arguments and of responses on or off, keeps them for 7, 30 or 90 days, and adds extra names to mask; Save shows Saved.",
      proof: "After a reload the tab shows the saved settings.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "recording-off-deletes",
      outcome: "works",
      observed:
        "Turning off recording of arguments or of responses also deletes the ones already stored.",
      proof: "Earlier calls of a task no longer show their arguments or response.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "invalid-masked-names",
      outcome: "refuses",
      observed:
        "More than 50 extra names to mask, or a name longer than 64 characters, is refused.",
      proof: "The saved settings do not change.",
      surfaces: ["cloud-web", "self-host-web", "cloud-api", "self-host-api"],
    },
    {
      id: "api-list",
      outcome: "works",
      observed:
        "With an owner's or admin's token, the organization's tasks and one task's calls are listed the way the Tasks page shows them.",
      proof: "A task an agent worked on over MCP is in the list, and its detail lists its calls.",
      surfaces: ["cloud-api", "self-host-api"],
    },
    {
      id: "api-settings",
      outcome: "works",
      observed: "With a token, the task insights settings are read and changed.",
      proof: "Reading them again returns the changed values.",
      surfaces: ["cloud-api", "self-host-api"],
    },
    {
      id: "mcp-task-id",
      outcome: "works",
      observed:
        "An agent groups its calls into one task by sending the same task ID with each call or execute.",
      proof: "Tasks lists those calls as one task under that ID.",
      surfaces: ["mcp"],
    },
  ],
};
