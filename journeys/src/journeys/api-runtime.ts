import { onHosts, onHostsWithPage } from "./api-hosts.ts";

export const skills = onHosts({
  prefix: "api-runtime",
  name: "skills",
  selfHostBuildsApps: true,
  feature: "skills.read-skills",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API lists a deployed app's skills and returns each one's files as committed, and refuses an unknown skill`,
  proves: ["skills.read-skills/api-read"],
});

export const tools = onHosts({
  prefix: "api-runtime",
  name: "tools",
  selfHostBuildsApps: true,
  feature: "tools.browse-tools",
  hosts: ["local", "cloud", "self-host"],
  title: (host) => `${host}'s API lists the tools of an app as soon as it is deployed`,
  proves: ["tools.browse-tools/api-list"],
});

export const call = onHosts({
  prefix: "api-runtime",
  name: "call",
  selfHostBuildsApps: true,
  feature: "tools.find-and-call",
  hosts: ["cloud", "self-host"],
  title: (host) =>
    `${host}'s API calls a tool and returns its result, and the call is listed among the organization's tool calls like one made over MCP`,
  proves: ["tools.find-and-call/api-call"],
});

export const resume = onHosts({
  prefix: "api-runtime",
  name: "resume",
  feature: "approvals.agent-approvals",
  hosts: ["local"],
  title: () =>
    "Local's API returns the approval a call waits on, resuming an accepted call returns its result, and a declined call resumes with a refusal",
  proves: ["approvals.agent-approvals/api-resume"],
});

export const data = onHosts({
  prefix: "api-runtime",
  name: "data",
  selfHostBuildsApps: true,
  feature: "apps.app-ui",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s app data endpoints run an app's mutation, its next query returns the change, and an unknown operation answers 404`,
  proves: ["apps.app-ui/api-app-data"],
});

export const workflows = onHosts({
  prefix: "api-runtime",
  name: "workflows",
  selfHostBuildsApps: true,
  feature: "automation.workflows",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API starts a workflow run, lists it with its status, and terminates it`,
  proves: ["automation.workflows/api-start"],
});

export const pair = onHostsWithPage({
  prefix: "api-runtime",
  name: "pair",
  feature: "local.open-dashboard",
  hosts: ["local"],
  title: () =>
    "With the API key, Local's pairing endpoint returns a one-time address that opens a connected dashboard; without it, it refuses",
  proves: ["local.open-dashboard/api-pair"],
  checkpoints: [
    {
      id: "connected",
      behavior: "local.open-dashboard/api-pair",
      caption: "The address from the pairing endpoint opens the dashboard signed in",
    },
  ],
});

export const context = onHosts({
  prefix: "api-runtime",
  name: "context",
  feature: "sign-in.cli-sign-in",
  hosts: ["cloud", "self-host"],
  title: (host) =>
    `With a token, ${host}'s context endpoint names the organization and role the token acts as, and refuses without one`,
  proves: ["sign-in.cli-sign-in/api-context"],
});

export const activity = onHosts({
  prefix: "api-runtime",
  name: "activity",
  selfHostBuildsApps: true,
  feature: "activity.tool-calls",
  hosts: ["cloud", "self-host"],
  title: (host) =>
    `With a token, ${host} lists a tool call made over MCP among the organization's tool calls`,
  proves: ["activity.tool-calls/api-list"],
});

export const publish = onHosts({
  prefix: "api-runtime",
  name: "publish",
  feature: "publishing.publish",
  hosts: ["cloud"],
  title: (host) =>
    `${host}'s API publishes a commit, which the app directory then lists, lists it among the organization's listings, and removes it`,
  proves: ["publishing.publish/api-publish"],
});

export const declared = [
  ...publish.declared,
  ...skills.declared,
  ...tools.declared,
  ...call.declared,
  ...resume.declared,
  ...data.declared,
  ...workflows.declared,
  ...pair.declared,
  ...context.declared,
  ...activity.declared,
];
