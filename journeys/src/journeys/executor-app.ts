import type { Journey } from "../contracts/journey.ts";

export const manage = {
  id: "executor-app.manage",
  feature: "tools.executor-app",
  surface: "mcp",
  title: "An agent creates and deploys an app through the Executor app's tools",
  instance: "local",
  proves: ["tools.executor-app/manage-from-agent"],
  checkpoints: [],
} as const satisfies Journey;

export const checkOwnAccount = {
  id: "executor-app.check-own-account",
  feature: "tools.executor-app",
  surface: "mcp",
  title:
    "An agent checks the Executor app's built-in account through the Executor app's tools, and cannot rename or delete it",
  instance: "local",
  proves: ["tools.executor-app/check-own-account", "tools.executor-app/own-account-kept"],
  checkpoints: [],
} as const satisfies Journey;

export const feedbackOff = {
  id: "executor-app.feedback-off",
  feature: "tools.executor-app",
  surface: "mcp",
  title: "With analytics off, feedback.submit is refused",
  instance: "local",
  proves: ["tools.executor-app/feedback-disabled"],
  checkpoints: [],
} as const satisfies Journey;

export const connectionLinkMcp = {
  id: "executor-app.connection-link-mcp",
  feature: "tools.executor-app",
  surface: "mcp",
  title:
    "An agent asks the Executor app for an account link, and the person opens it to the Connect account page",
  instance: "local",
  personIn: "local-web",
  proves: ["tools.executor-app/connection-link"],
  checkpoints: [],
} as const satisfies Journey;
