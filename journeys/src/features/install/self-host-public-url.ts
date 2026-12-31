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
        "After a restart at a new public URL, the unedited Executor app signs in at the new URL and each person's managed Executor key keeps working in it.",
      proof:
        "The app's provider discovers sign-in at the new URL, each person's Your Executor access account is still linked and fits the app's provider, and their automatic key is the same one.",
    },
    {
      id: "revoked-key-stays-revoked",
      outcome: "works",
      observed:
        "A person who revoked their managed Executor key has no key after the restart at a new public URL. The next time they use the Executor app, the call says access was restored and calls after it work, as at an unchanged URL.",
      proof:
        "The person's API keys list no automatic key after the restart, and one after the app's next call.",
    },
  ],
};
