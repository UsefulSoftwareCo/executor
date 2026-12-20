import type { Journey } from "../contracts/journey.ts";

export const connect = {
  id: "connect-from-link.connect",
  feature: "accounts.connect-from-link",
  surface: "local-web",
  title: "Connect an account from the link an agent sent",
  instance: "local",
  proves: ["accounts.connect-from-link/connect-from-link"],
  checkpoints: [
    {
      id: "form",
      behavior: "accounts.connect-from-link/connect-from-link",
      caption: "The link opens the app's account form",
    },
    {
      id: "connected",
      behavior: "accounts.connect-from-link/connect-from-link",
      caption: "Saving says the account is connected",
    },
  ],
} as const satisfies Journey;

export const cancel = {
  id: "connect-from-link.cancel",
  feature: "accounts.connect-from-link",
  surface: "local-web",
  title: "Cancelling a connection link saves nothing",
  instance: "local",
  proves: ["accounts.connect-from-link/cancel"],
  checkpoints: [
    {
      id: "cancelled",
      behavior: "accounts.connect-from-link/cancel",
      caption: "Cancelling says no credentials were saved",
    },
  ],
} as const satisfies Journey;

export const connectMcp = {
  id: "connect-from-link.connect-mcp",
  feature: "accounts.connect-from-link",
  surface: "mcp",
  title: "The person connects an account from the agent's link, and the agent's next call uses it",
  instance: "local",
  personIn: "local-web",
  proves: ["accounts.connect-from-link/connect-from-link"],
  checkpoints: [],
} as const satisfies Journey;
