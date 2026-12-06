import type { Journey } from "../contracts/journey.ts";
import { randomlyOrdered } from "../contracts/listings.ts";

const [appCards] = randomlyOrdered;

export const rename = {
  id: "rename-app.rename",
  feature: "apps.rename-app",
  surface: "local-web",
  title: "Save name renames the app on its page and on the Apps page",
  instance: "local",
  proves: ["apps.rename-app/rename"],
  checkpoints: [
    {
      id: "renamed",
      behavior: "apps.rename-app/rename",
      caption: "The app's heading shows the new name",
    },
    {
      id: "listed",
      behavior: "apps.rename-app/rename",
      caption: "The Apps page shows the new name after a reload",
      unordered: appCards,
    },
  ],
} as const satisfies Journey;

export const nameTaken = {
  id: "rename-app.name-taken",
  feature: "apps.rename-app",
  surface: "local-web",
  title: "Renaming to a name another app uses is refused",
  instance: "local",
  proves: ["apps.rename-app/name-taken"],
  checkpoints: [
    { id: "refused", behavior: "apps.rename-app/name-taken", caption: "The taken name is refused" },
    {
      id: "kept",
      behavior: "apps.rename-app/name-taken",
      caption: "After a reload the app keeps its name",
    },
  ],
} as const satisfies Journey;
