import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.agent-readable-site",
  title: "Pages for agents",
  summary:
    "Plain-text versions of the website that an agent reads, including a setup prompt a person pastes into their agent to start using Executor.",
  reaches: [
    reach(
      "marketing",
      ["Copy the setup prompt from the website", "Paste it into an agent"],
      [route("/setup-prompt.md"), http("GET", "/setup-prompt.md")],
    ),
    reach(
      "marketing",
      ["An agent reads the website"],
      [
        route("/llms.txt"),
        route("/index.md"),
        route("/pricing.md"),
        http("GET", "/llms.txt"),
        http("GET", "/index.md"),
        http("GET", "/pricing.md"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "setup-prompt",
      outcome: "works",
      observed:
        "The setup prompt asks the agent to help the person sign in, connect Executor over MCP, and build a first app without asking for credentials in chat.",
      proof: "An agent that follows it reaches the sign-in page and then lists Executor's tools.",
    },
    {
      id: "llms-index",
      outcome: "works",
      observed:
        "llms.txt describes Executor in plain text and links to the documentation and the other plain-text pages.",
      proof: "Each page it links to answers with Markdown rather than HTML.",
    },
    {
      id: "pricing-text",
      outcome: "works",
      observed: "pricing.md lists the same plans and prices as the pricing page.",
      proof: "A change to a plan on the pricing page appears in pricing.md.",
    },
  ],
};
