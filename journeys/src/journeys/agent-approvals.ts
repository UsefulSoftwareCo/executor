import type { Journey } from "../contracts/journey.ts";

export const resumeUnavailableCli = {
  id: "agent-approvals.resume-refused-cli",
  feature: "approvals.agent-approvals",
  surface: "cli",
  title: "executor resume on a request that cannot be resumed says why and lists open requests",
  instance: "local",
  proves: ["approvals.agent-approvals/resume-unavailable"],
  checkpoints: [],
} as const satisfies Journey;

export const resumeUnavailableMcp = {
  id: "agent-approvals.resume-refused-mcp",
  feature: "approvals.agent-approvals",
  surface: "mcp",
  title: "resume on a request that cannot be resumed says why and lists open requests",
  instance: "local",
  proves: ["approvals.agent-approvals/resume-unavailable"],
  checkpoints: [],
} as const satisfies Journey;

export const cannotOpen = {
  id: "agent-approvals.cannot-open",
  feature: "approvals.agent-approvals",
  surface: "local-web",
  title: "An approval link for a request that does not exist cannot be opened",
  instance: "local",
  proves: ["approvals.agent-approvals/cannot-open"],
  checkpoints: [
    {
      id: "refused",
      behavior: "approvals.agent-approvals/cannot-open",
      caption: "An approval link for no request says it cannot open it",
    },
  ],
} as const satisfies Journey;

export const answerMcp = {
  id: "agent-approvals.answer-mcp",
  feature: "approvals.agent-approvals",
  surface: "mcp",
  title: "Through the agent, resume declines one paused call and accepts another",
  instance: "local",
  proves: ["approvals.agent-approvals/answer-through-agent", "approvals.agent-approvals/decline"],
  checkpoints: [],
} as const satisfies Journey;

export const answerCli = {
  id: "agent-approvals.answer-cli",
  feature: "approvals.agent-approvals",
  surface: "cli",
  title: "executor resume declines one paused call and accepts another",
  instance: "local",
  proves: ["approvals.agent-approvals/answer-through-agent", "approvals.agent-approvals/decline"],
  checkpoints: [],
} as const satisfies Journey;

export const approveInBrowser = {
  id: "agent-approvals.browser-approve",
  feature: "approvals.agent-approvals",
  surface: "local-web",
  title: "Just this once on the approval page lets the agent's resume continue the call",
  instance: "local",
  agent: "browser",
  proves: ["approvals.agent-approvals/approve-in-browser"],
  checkpoints: [
    {
      id: "review",
      behavior: "approvals.agent-approvals/approve-in-browser",
      caption: "The link the agent shows opens the request for review",
    },
    {
      id: "approved",
      behavior: "approvals.agent-approvals/approve-in-browser",
      caption: "Approving says the answer was saved and to return to the agent",
    },
  ],
} as const satisfies Journey;

export const declineInBrowser = {
  id: "agent-approvals.browser-decline",
  feature: "approvals.agent-approvals",
  surface: "local-web",
  title: "Decline on the approval page refuses the call, and the agent is told",
  instance: "local",
  agent: "browser",
  proves: ["approvals.agent-approvals/decline"],
  checkpoints: [
    {
      id: "review",
      behavior: "approvals.agent-approvals/decline",
      caption: "The link the agent shows opens the request for review",
    },
    {
      id: "declined",
      behavior: "approvals.agent-approvals/decline",
      caption: "Declining says the answer was saved",
    },
  ],
} as const satisfies Journey;

export const approveInBrowserMcp = {
  id: "agent-approvals.browser-approve-mcp",
  feature: "approvals.agent-approvals",
  surface: "mcp",
  title: "An agent in browser approval mode shows a link, and resume continues once it is approved",
  instance: "local",
  agent: "browser",
  personIn: "local-web",
  proves: ["approvals.agent-approvals/approve-in-browser"],
  checkpoints: [],
} as const satisfies Journey;

export const clientConfirms = {
  id: "agent-approvals.client-confirms",
  feature: "approvals.agent-approvals",
  surface: "mcp",
  title:
    "With approvals in the client, the client's own prompt confirms a program's call and no resume is needed",
  instance: "local",
  agent: "native",
  proves: ["approvals.agent-approvals/client-confirms"],
  checkpoints: [],
} as const satisfies Journey;
