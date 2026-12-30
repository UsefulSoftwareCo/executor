import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "skills.edit-skills",
  title: "Edit skills",
  summary:
    "Write and edit an app's skills in the dashboard, saving and deploying them in one step.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Skills", "New skill, or a skill", "Save"],
      [
        route("/apps/$appId"),
        http("POST", "/api/apps/:app/commits"),
        http("POST", "/api/apps/:app/deploy"),
      ],
    ),
    ...hosted(
      ["An app", "Skills", "New skill, or a skill", "Save"],
      [
        orgRoute("/apps/$appId"),
        orgApi("POST", "/apps/:app/commits"),
        orgApi("POST", "/apps/:app/deploy"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "first-skill",
      outcome: "works",
      observed:
        "An app with no skills offers Give your app its first skill, with an identifier and a description.",
      proof: "The new skill is listed on the Skills tab and returned by the skills tool.",
    },
    {
      id: "save-and-deploy",
      outcome: "works",
      observed: "Saving an edit says Saved. Deploying…, then Saved and deployed.",
      proof: "The skills tool returns the edited text.",
    },
    {
      id: "deploy-fails-after-save",
      outcome: "fails",
      observed:
        "When the deploy fails, the editor says the change is saved but not deployed and offers Retry deploy.",
      proof: "The skills tool still returns the previous text until a deploy succeeds.",
    },
    {
      id: "read-only-skill",
      outcome: "refuses",
      observed: "A skill the app generates is read-only and says to ask your agent to update it.",
      proof: "The editor offers no Save for it.",
    },
    {
      id: "discard",
      outcome: "works",
      observed: "Discard drops unsaved edits.",
      proof: "The skill shows its saved text again.",
    },
  ],
};
