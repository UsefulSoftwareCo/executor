import type { Feature } from "../../contracts/feature.ts";
import { cli, hostedApi, http, orgApi, reach, tool } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "tools.find-and-call",
  title: "Find and call tools",
  summary:
    "An agent, or a person in a terminal, finds app tools by words, reads their exact signatures, and calls them.",
  reaches: [
    reach(
      "mcp",
      ["Use the search tool", "Use describe on the paths found", "Use call with a path and input"],
      [tool("search"), tool("describe"), tool("call")],
    ),
    reach(
      "cli",
      ["Run executor search, executor describe, then executor call"],
      [cli("executor search"), cli("executor describe"), cli("executor call")],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/tools/index"),
        http("GET", "/v1/tools/get"),
        http("POST", "/v1/tools/call"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [orgApi("POST", "/apps/:app/tools/call")],
    ),
  ],
  behaviors: [
    {
      id: "local-stdio",
      outcome: "works",
      observed: "A local app can list and call the tools of a command it starts over MCP stdio.",
      proof:
        "The app lists a prefixed tool and returns the child process's answer to a call, while a host without process access refuses to start it.",
      surfaces: ["mcp"],
    },
    {
      id: "search-by-words",
      outcome: "works",
      observed:
        "search returns matching tools with exact paths, one-line descriptions and input types, listing each app and its linked accounts once.",
      proof: "A tool listed on an app's Tools tab is found by a word from its description.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "search-pages",
      outcome: "works",
      observed:
        "When there are more matches than fit, search returns a next value that reads the following page.",
      proof: "The last page returns no next value, and no tool repeats across pages.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "describe",
      outcome: "works",
      observed:
        "describe returns the whole description and TypeScript signature of tools at exact paths.",
      proof: "The signature's input matches the inputs shown on the Tools tab.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "describe-unknown-path",
      outcome: "refuses",
      observed: "describe lists unknown paths as missing, with the closest paths.",
      proof: "No signature is returned for a missing path.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "call",
      outcome: "works",
      observed:
        "call runs one tool, or several independent ones concurrently, returning each result in order with ok and its value or error.",
      proof: "The calls appear in the activity log with the same results.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "call-needs-approval",
      outcome: "works",
      observed: "A call that needs approval returns approval-required instead of running.",
      proof: "The service is unchanged until the approval is answered.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "unavailable-app",
      outcome: "fails",
      observed:
        "search reports apps that cannot list tools right now, such as one whose account needs reconnecting.",
      proof: "The reported app's tools are absent from the results rather than stale.",
      surfaces: ["mcp"],
    },
    {
      id: "api-call",
      outcome: "works",
      observed: "Calling a tool through the API returns its result, or the approval it waits on.",
      proof: "The call is recorded like a call made over MCP.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
