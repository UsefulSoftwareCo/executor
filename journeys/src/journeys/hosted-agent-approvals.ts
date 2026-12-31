import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const unknown = onBoth({
  prefix: "hosted-agent-approvals",
  name: "unknown",
  feature: "approvals.agent-approvals",
  title: (product) =>
    `On ${product}, an approval link for a request that does not exist cannot be opened`,
  proves: ["approvals.agent-approvals/cannot-open"],
  checkpoints: [
    {
      id: "refused",
      behavior: "approvals.agent-approvals/cannot-open",
      caption: "The approval page says it cannot open this request",
    },
  ],
});

export const approveCloud = {
  id: "hosted-agent-approvals.approve-cloud",
  feature: "approvals.agent-approvals",
  surface: "cloud-web",
  title:
    "On Cloud, approving an agent's request in the browser lets the agent's resume continue the call",
  instance: "cloud",
  person: "signed-in",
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
      caption: "Approving says the answer was saved",
    },
  ],
} as const satisfies Journey;

export const declineCloud = {
  id: "hosted-agent-approvals.decline-cloud",
  feature: "approvals.agent-approvals",
  surface: "cloud-web",
  title: "On Cloud, declining an agent's request in the browser tells the agent it was declined",
  instance: "cloud",
  person: "signed-in",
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

export const approveSelfHost = {
  ...approveCloud,
  id: "hosted-agent-approvals.approve-self-host",
  npmRegistry: "stand-in",
  surface: "self-host-web",
  title:
    "On self-host, approving an agent's request in the browser lets the agent's resume continue the call",
  instance: "self-host",
} as const satisfies Journey;

export const declineSelfHost = {
  ...declineCloud,
  id: "hosted-agent-approvals.decline-self-host",
  npmRegistry: "stand-in",
  surface: "self-host-web",
  title:
    "On self-host, declining an agent's request in the browser tells the agent it was declined",
  instance: "self-host",
} as const satisfies Journey;

export const nativeSelfHost = {
  id: "hosted-agent-approvals.native-self-host",
  feature: "approvals.agent-approvals",
  surface: "mcp",
  title:
    "On self-host, with approvals in the client, the client's own prompt confirms or declines a program's call",
  instance: "self-host",
  person: "signed-in",
  agent: "native",
  npmRegistry: "stand-in",
  proves: ["approvals.agent-approvals/client-confirms"],
  checkpoints: [],
} as const satisfies Journey;
