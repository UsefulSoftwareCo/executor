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
      id: "retired-local-command",
      outcome: "refuses",
      observed:
        "An app that an earlier beta made to start a command on the computer starts nothing. Its tool list and its calls say what to do instead.",
      proof:
        "Search and a call both tell the person to remove the app, and the command has not run.",
      surfaces: ["mcp"],
    },
    {
      id: "local-command-variables",
      outcome: "works",
      observed:
        "A command a new-format app starts on Local gets a short list of environment variables, what the app sets itself, and the names the person allows in EXECUTOR_COMMAND_VARIABLES. When such a call or tool list fails and the command or its error output names another variable of the server, the error names it and says how to allow it. A proxy address with a login that was not passed is named the same way after any such failure.",
      proof:
        "The command reports the names it received. A failed call's error names the variable without its value, and the command receives it once the server allows it. EXECUTOR_ variables are never passed on.",
      surfaces: ["mcp"],
    },
    {
      id: "local-command-programs",
      outcome: "works",
      observed:
        "On Linux and macOS, a command a new-format app starts on Local is found in the folders on the PATH of the person's login shell, also when Executor was started without them. A PATH the app sets itself is used as it is.",
      proof:
        "The app lists and calls the tools of a program that only the login shell's PATH holds. With a PATH of its own, the app does not find it. No command starts once its caller has gone.",
      surfaces: ["mcp"],
    },
    {
      id: "search-by-words",
      outcome: "works",
      observed:
        "search returns matching tools with exact paths, one-line descriptions and input types, listing each app and its linked accounts once. Router namespaces include the title and first line of the description when provided. Each tool says whether it only reads and whether that is confirmed, when its app says so.",
      proof: "A tool listed on an app's Tools tab is found by a word from its description.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "per-app-tool-description",
      outcome: "works",
      observed:
        "With one tool per app, that tool's description includes the first line of the app's description before its operations. That is the author's, or the connected service's own when the author wrote none. An app with neither keeps the operations-only text.",
      proof:
        "An app whose root router describes the library lists that sentence on its MCP tool, an app that only connects an API lists the API document's own first line, and an app with no description lists only its name and operations.",
      surfaces: ["mcp"],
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
        "describe returns the whole description and TypeScript signature of tools at exact paths. It shows the type encoded by JSON string inputs, and the same router summaries and read-only marks as search.",
      proof:
        "The signature matches the Tools tab and preserves nested choices. Optional and defaulted strings can be omitted and accept a string when supplied.",
      surfaces: ["mcp", "cli"],
    },
    {
      id: "app-tool-inputs",
      outcome: "works",
      observed:
        "When a connection gives each app its own tool, that tool names its operations' fields. For an app that takes an account on each call, it says where the account goes and lists the linked accounts.",
      proof: "A call built only from the listed tool runs without a refused attempt first.",
      surfaces: ["mcp"],
    },
    {
      id: "account-input-types",
      outcome: "works",
      observed:
        "When an app's accounts define a tool's input differently, search and describe show each account's own fields.",
      proof:
        "Each account's branch of the input type names the fields that account's service takes.",
      surfaces: ["mcp"],
    },
    {
      id: "app-tool-account-unclear",
      outcome: "works",
      observed:
        "When several accounts are linked to an app, its own tool tells the agent to ask which one to use before changing anything if the request does not say, and to name the account it used.",
      proof:
        "The instruction appears once a second account is linked, and not while there is only one.",
      surfaces: ["mcp"],
    },
    {
      id: "app-tool-two-accounts",
      outcome: "refuses",
      observed:
        "A call to an app's own tool that names one account beside the operation and a different one in its input is refused, and nothing runs. The same account in both places runs once.",
      proof: "The answer says the call names two different accounts and how to name one.",
      surfaces: ["mcp"],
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
      id: "call-refused-before-running",
      outcome: "refuses",
      observed:
        "When a call is stopped before its tool starts, because the approval policy denied it or failed, or because the call named the wrong kind, the error says why and does not say the call may have changed data.",
      proof:
        "The tool wrote nothing. An error raised once the tool has started still warns against repeating the change, even when it imitates a refusal.",
      surfaces: ["mcp", "local-api"],
    },
    {
      id: "call-failed-read",
      outcome: "fails",
      observed:
        "When a query fails, the error gives the advice for a read. It does not say the call may have changed data, even when the call names only the app and tool.",
      proof: "A failed query is not told to avoid repeating it, while a failed mutation still is.",
      surfaces: ["local-api"],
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
      id: "call-no-usable-result",
      outcome: "fails",
      observed:
        "When a tool's code returns nothing, or a value that is not JSON or does not match its declared output, the error says that the tool ran and what its code must return instead. It does not say whether a change was made.",
      proof:
        "A query and a mutation that return nothing both fail this way, and the mutation's write is there.",
      surfaces: ["mcp"],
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
      id: "app-page-shown",
      outcome: "works",
      observed: "A chat that shows a tool's page reads it from the app through Executor.",
      proof: "The read returns the page the app gave, under the address Executor listed.",
      surfaces: ["mcp"],
    },
    {
      id: "app-page-missing",
      outcome: "fails",
      observed:
        "When a chat can't get an app's page, the error says whether the page is not there or the app could not provide it.",
      proof:
        "A page the app doesn't have is not found, and a page the app fails to give names the app as the cause. A failure of Executor's own blames neither.",
      surfaces: ["mcp"],
    },
    {
      id: "request-too-large",
      outcome: "refuses",
      observed:
        "A request larger than one MCP request may carry, such as a call with very large input, is refused with a message giving the limit, saying nothing was done and to send less in one call.",
      proof: "The refusal comes before any tool runs, and a call within the limit still answers.",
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
