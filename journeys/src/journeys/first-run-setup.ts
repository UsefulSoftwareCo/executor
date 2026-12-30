import type { Journey } from "../contracts/journey.ts";

export const create = {
  id: "first-run-setup.create",
  feature: "sign-in.first-run-setup",
  surface: "self-host-web",
  title: "Setting up a new self-hosted server creates the administrator and the organization",
  instance: "self-host",
  person: "none",
  proves: ["sign-in.first-run-setup/create-administrator"],
  checkpoints: [
    {
      id: "form",
      behavior: "sign-in.first-run-setup/create-administrator",
      caption: "A new server asks for the administrator and the organization",
    },
    {
      id: "created",
      behavior: "sign-in.first-run-setup/create-administrator",
      caption: "Setup signs the administrator in and opens the organization's setup guide",
    },
  ],
} as const satisfies Journey;

export const onlyOnce = {
  id: "first-run-setup.only-once",
  feature: "sign-in.first-run-setup",
  surface: "self-host-web",
  title: "Once an administrator exists, the server offers sign-in instead of setup",
  instance: "self-host",
  person: "signed-in",
  proves: ["sign-in.first-run-setup/setup-only-once"],
  checkpoints: [
    {
      id: "sign-in",
      behavior: "sign-in.first-run-setup/setup-only-once",
      caption: "The server offers Sign in to Executor, not setup",
    },
  ],
} as const satisfies Journey;
