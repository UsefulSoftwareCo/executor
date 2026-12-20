import type { Journey } from "../contracts/journey.ts";

export const remove = {
  id: "delete-app.delete",
  feature: "apps.delete-app",
  surface: "local-web",
  title: "Confirming Delete app removes the app and keeps the accounts",
  instance: "local",
  proves: ["apps.delete-app/delete"],
  checkpoints: [
    {
      id: "confirm",
      behavior: "apps.delete-app/delete",
      caption: "Delete app asks for confirmation",
    },
    {
      id: "gone",
      behavior: "apps.delete-app/delete",
      caption: "The app is gone from the Apps page",
    },
    {
      id: "accounts",
      behavior: "apps.delete-app/delete",
      caption: "The accounts are still on the Accounts page",
    },
  ],
} as const satisfies Journey;

export const managedKept = {
  id: "delete-app.managed-kept",
  feature: "apps.delete-app",
  surface: "local-web",
  title: "The app Executor manages says it cannot be deleted, and stays on the Apps page",
  instance: "local",
  proves: ["apps.delete-app/managed-app-kept"],
  checkpoints: [
    {
      id: "managed",
      behavior: "apps.delete-app/managed-app-kept",
      caption: "Executor's Settings say it is managed by Executor and offer no Delete",
    },
    {
      id: "still-listed",
      behavior: "apps.delete-app/managed-app-kept",
      caption: "The Apps page still lists Executor",
      unordered: {
        items: 'link "Open ',
        because: "the Apps page lists apps in id order, and Local mints app ids at random",
      },
    },
  ],
} as const satisfies Journey;
