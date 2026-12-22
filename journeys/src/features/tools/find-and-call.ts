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
      id: "managed-browser-session",
      outcome: "works",
      observed:
        "An app can combine approved browser exploration, same-origin JSON requests and selected WebMCP tools with existing tools across multiple sites. Each site uses its own linked profiles. Tools can opt in to briefly reuse a live start page between calls. A site can declare background Watchers to deliver activity to the app as it happens.",
      proof:
        "Local starts Browse on demand without a separately configured service. On self-host, organizations with matching app and profile IDs retain separate sessions. An approved tool opens an allowed page in the selected profile, restores its own session after restart and cannot read a different profile or another app’s tab. Opted-in calls share page state with fresh handles; stale handles are rejected and a default call or an expired app-configured idle timeout gives a fresh page. Two profiles retain separate cookies and local storage when reopened while a sibling tab is live and after restart. Native IndexedDB keys and blobs survive a clean close and reopen. The shared process mode refuses an unverified partition proxy. With the managed Browse build, closing one profile checkpoints its session while another site remains open. Changing display names preserves site permissions. A successful action retains its result when session persistence is unconfirmed. One approved batch can collect a snapshot, network metadata and WebMCP descriptions without repeating steps. Exploration links request metadata to possible steps without query values. A selected endpoint can expose JSON types. Reading selected sample fields requires a separate one-time profile review. Declined, expired, reused and mismatched tickets cannot start inspection. Declining an exploration call leaves the page untouched. Fill requires a direct editable control and refuses password, verification code and payment fields even when reached through a label. Watchers return bounded activity signals for notifications, DOM changes, same-origin responses and incoming WebSocket messages. A linked profile wakes its app through a signed callback without a schedule. Retries preserve signal IDs and reject replayed claims. A viewer or tool takes priority. Observation resumes automatically and signals a gap. A stale cursor signals a gap. Profiles without the watcher permission refuse observation.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
    {
      id: "browser-session",
      outcome: "works",
      observed:
        "A local app can run a site-specific tool in its selected Executor Browse identity.",
      proof:
        "An approved call returns validated page data and closes its tab, while declining the call leaves the browser untouched.",
      surfaces: ["local-api"],
    },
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
        "search returns matching tools with exact paths, one-line descriptions and input types, listing each app and its linked accounts once. Router namespaces include the title and first line of the description when provided.",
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
        "describe returns the whole description and TypeScript signature of tools at exact paths. It shows the type encoded by JSON string inputs and the same router summaries as search.",
      proof:
        "The signature matches the Tools tab and preserves nested choices. Optional and defaulted strings can be omitted and accept a string when supplied.",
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
      id: "call-rejected-input",
      outcome: "refuses",
      observed:
        "A call rejected by the tool’s input schema explains how to correct the input, including when the tool can write.",
      proof:
        "A rejected query and mutation both identify the missing field. A mutation with invalid output still warns against repeating the change.",
      surfaces: ["mcp"],
    },
    {
      id: "call-service-refusal",
      outcome: "fails",
      observed:
        "When a service refuses a call with a 403, or another 4xx its OpenAPI document does not describe, the error quotes the message the service stated in its JSON body. This holds for imported OpenAPI tools and for apps that read the answer with decodeJson.",
      proof:
        "An undeclared 400 and a 403 show the service's own message, and nothing else from the body.",
      surfaces: ["mcp"],
    },
    {
      id: "call-result-undefined",
      outcome: "works",
      observed:
        "Tool results omit undefined properties and return null for undefined or missing array elements.",
      proof:
        "A mutation that returns an undefined property completes and records exactly one write.",
      surfaces: ["local-api"],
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
      proof:
        "The app's tools are absent, and a failed OpenAPI download identifies the source origin and HTTP status when available.",
      surfaces: ["mcp"],
    },
    {
      id: "outbound-websocket",
      outcome: "works",
      observed: "A tool running on Cloud can exchange WebSocket messages with an upstream service.",
      proof:
        "The tool returns the service’s replies through a WebSocket constructor, a fetch upgrade, and an upgrade authenticated with a linked account.",
      surfaces: ["cloud-api"],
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
