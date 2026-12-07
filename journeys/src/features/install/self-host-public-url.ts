import type { Feature } from "../../contracts/feature.ts";
import { orgApi, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.self-host-public-url",
  title: "Change the public URL",
  summary:
    "A self-hosted Executor moved to a new public URL keeps its built-in Executor app working at that URL.",
  reaches: [
    reach(
      "self-host-api",
      [
        "Set BETTER_AUTH_URL to the new public URL",
        "Restart the server",
        "Read the Executor app and its linked accounts",
      ],
      [orgApi("GET", "/apps/:app/source"), orgApi("GET", "/apps/:app/accounts/user")],
    ),
  ],
  behaviors: [
    {
      id: "default-app-follows",
      outcome: "works",
      observed:
        "After a restart at a new public URL, the unedited Executor app signs in at the new URL and each person's managed Executor key is replaced with one that fits it.",
      proof:
        "The app's provider discovers sign-in at the new URL, and each person has one linked Your Executor access account for the app's provider.",
    },
  ],
};
