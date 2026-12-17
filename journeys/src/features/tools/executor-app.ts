import type { Feature } from "../../contracts/feature.ts";
import { reach, tool } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "tools.executor-app",
  title: "Executor app",
  summary:
    "A built-in app whose tools let an agent manage Executor itself: apps, accounts, connection links, schedules, workflows, webhooks, and feedback.",
  unsure:
    "Its tool paths are generated from Executor's own management interface, so the map names the MCP tools used to reach them rather than each path.",
  reaches: [
    reach(
      "mcp",
      ["search for executor", "call or execute with an executor tool path"],
      [tool("search"), tool("call"), tool("execute")],
    ),
  ],
  behaviors: [
    {
      id: "manage-from-agent",
      outcome: "works",
      observed: "An agent lists, creates and deploys apps through the Executor app's tools.",
      proof: "The changes appear on the dashboard's Apps page.",
    },
    {
      id: "connection-link",
      outcome: "works",
      observed:
        "An agent asks the Executor app for an account connection and receives a link for the person to open.",
      proof: "Opening the link shows the Connect account page for that app.",
    },
    {
      id: "check-own-account",
      outcome: "works",
      observed:
        "An agent checks the Executor app's own built-in account with accounts.check and gets the account's health report.",
      proof: "The report lists the Executor app, which defines no check for that account.",
    },
    {
      id: "own-account-kept",
      outcome: "refuses",
      observed:
        "Renaming or deleting the Executor app's own built-in account through accounts.update or accounts.remove is refused.",
      proof: "The account keeps its Local Executor name and stays linked to the Executor app.",
    },
    {
      id: "send-feedback",
      outcome: "works",
      observed:
        "An agent sends feedback about Executor with the Executor app's feedback.submit tool.",
      proof: "The call returns accepted.",
    },
    {
      id: "feedback-disabled",
      outcome: "refuses",
      observed: "When product analytics are turned off, feedback.submit is refused.",
      proof: "The call returns an error saying feedback is disabled.",
    },
  ],
};
