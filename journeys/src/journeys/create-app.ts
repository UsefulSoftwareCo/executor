import type { Journey } from "../contracts/journey.ts";

export const cli = {
  id: "create-app.cli",
  feature: "apps.create-app",
  surface: "cli",
  title: "Create an app from files on the host's framework version",
  instance: "local",
  proves: [
    "apps.create-app/framework-version",
    "apps.create-app/create-from-files",
    "apps.create-app/invalid-source-refused",
  ],
  checkpoints: [],
} as const satisfies Journey;

export const web = {
  id: "create-app.web",
  feature: "apps.create-app",
  surface: "local-web",
  title: "From scratch turns a description into a prompt for an agent",
  instance: "local",
  proves: ["apps.create-app/prompt-for-agent"],
  checkpoints: [
    {
      id: "prompt",
      behavior: "apps.create-app/prompt-for-agent",
      caption: "From scratch shows the prompt with the description",
    },
  ],
} as const satisfies Journey;
