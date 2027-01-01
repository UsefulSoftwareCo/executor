import type { Feature } from "../../contracts/feature.ts";
import { cli, reach, tool } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "tools.execute",
  title: "Run a program over your apps",
  summary:
    "Run a JavaScript program in which app tools are async functions, so that one result can feed the next call and only what is needed comes back.",
  reaches: [
    reach("mcp", ["Use the execute tool with a program"], [tool("execute")]),
    reach("cli", ["Run executor execute with the program"], [cli("executor execute")]),
  ],
  behaviors: [
    {
      id: "built-format-outlives-a-failure",
      outcome: "works",
      observed:
        "When a program deploys an app and then fails, the answer's list of calls still says which app format the deploy built.",
      proof: "A program that throws after deploying a v1 app names v1 beside the deploy.",
      surfaces: ["mcp"],
    },
    {
      id: "chained-calls",
      outcome: "works",
      observed:
        "A program that calls several tools, passing one result into the next, returns the program's return value.",
      proof: "The returned value reflects every call, and each call appears in the activity log.",
    },
    {
      id: "pauses-for-approval",
      outcome: "works",
      observed:
        "When a call in the program needs approval or input, execute returns approval-required or input-required.",
      proof: "After resume, the same program continues from that call instead of starting again.",
    },
    {
      id: "program-error",
      outcome: "fails",
      observed:
        "A program that throws returns the error and names the calls that already ran; they are not rolled back.",
      proof:
        "The completed calls' effects remain at the service. When an error includes a location, its line and column point into the submitted program.",
    },
    {
      id: "limits",
      outcome: "refuses",
      observed:
        "A program that runs too long or makes too many tool calls is stopped with a message saying which limit it hit.",
      proof: "No further tool calls from that program are recorded.",
    },
  ],
};
