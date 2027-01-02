import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "tools.run-tool",
  title: "Run a tool",
  summary:
    "Run one of an app's tools from the dashboard with a form or JSON input, and see its result.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Tools", "A tool", "Input", "Run"],
      [
        route("/apps/$appId"),
        http("POST", "/dashboard/api/apps/:app/tools/run"),
        http("GET", "/dashboard/api/apps/:app/tools/approvals/:requestId"),
        http("POST", "/dashboard/api/apps/:app/tools/approvals/:requestId"),
      ],
    ),
    ...hosted(
      ["An app", "Tools", "A tool", "Input", "Run"],
      [
        orgRoute("/apps/$appId"),
        orgApi("POST", "/apps/:app/tools/run"),
        orgApi("GET", "/apps/:app/tools/approvals/:requestId"),
        orgApi("POST", "/apps/:app/tools/approvals/:requestId"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "run-with-form",
      outcome: "works",
      observed:
        "Filling the input form and running the tool shows its result and which account it ran as.",
      proof: "The result matches the service, and the call has a reference in the activity log.",
    },
    {
      id: "json-input",
      outcome: "works",
      observed: "Switching the input format to JSON accepts a JSON object as the input.",
      proof: "The same result is returned as with the form.",
    },
    {
      id: "invalid-json-refused",
      outcome: "refuses",
      observed: "Input that is not valid JSON says Enter valid JSON and does not run.",
      proof: "No call is recorded.",
    },
    {
      id: "approval-in-dashboard",
      outcome: "works",
      observed: "A tool that needs approval asks for it in the dashboard before it runs.",
      proof: "The tool runs only after approval, and declining leaves the service unchanged.",
    },
    {
      id: "tool-fails",
      outcome: "fails",
      observed: "A tool that fails shows the service's error instead of a result.",
      proof: "The call is recorded as failed.",
    },
    {
      id: "returned-tab",
      outcome: "works",
      observed:
        "A tab that was in the background keeps the input typed there. Run tool waits until the tab has read again which accounts it runs as. A run submitted with different accounts than those linked is refused.",
      proof:
        "Two accounts of one service traded places while the tab was hidden, and one was later replaced and deleted. The tab names the accounts as they are now before the tool can run, the tool reports the same ones, and the input is still filled in. A call held while the accounts swap is refused until the person runs it again.",
      surfaces: ["local-web"],
    },
  ],
};
