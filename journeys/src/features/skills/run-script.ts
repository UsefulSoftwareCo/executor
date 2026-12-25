import type { Feature } from "../../contracts/feature.ts";
import { reach, tool } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "skills.run-script",
  title: "Run a skill's script",
  summary:
    "Run a program saved in an app's skill, with an input, instead of writing the program again.",
  reaches: [
    reach(
      "mcp",
      ["Read the skill", "Use the execute tool with the script and the skill's revision"],
      [tool("execute"), tool("skills")],
    ),
  ],
  behaviors: [
    {
      id: "runs-with-input",
      outcome: "works",
      observed: "The saved program runs with the input it was given and returns its value.",
      proof: "The returned value and the recorded tool calls follow from the input.",
    },
    {
      id: "asks-for-approval",
      outcome: "works",
      observed:
        "A call in the script that needs approval pauses it, as it does in a program sent as code.",
      proof: "Nothing after the call runs until resume accepts it; then the same program finishes.",
    },
    {
      id: "changed-script",
      outcome: "refuses",
      observed: "A script whose skill changed since the agent read it does not run.",
      proof: "The answer says the skill changed, and none of the script's calls took effect.",
    },
  ],
};
