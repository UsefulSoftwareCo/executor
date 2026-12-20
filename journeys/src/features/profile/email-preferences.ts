import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.email-preferences",
  title: "Unsubscribe",
  summary: "Stop optional emails from Executor from the link in an email.",
  reaches: [
    reach(
      "cloud-web",
      ["Open the unsubscribe link in an Executor email", "Unsubscribe"],
      [route("/email/unsubscribe"), http("*", "/api/email/unsubscribe")],
    ),
  ],
  behaviors: [
    {
      id: "unsubscribe",
      outcome: "works",
      observed: "Unsubscribe from a valid link says You're unsubscribed.",
      proof: "No further optional emails are sent to that address.",
    },
    {
      id: "invalid-link",
      outcome: "refuses",
      observed: "An invalid link says This link is not valid and how to get help.",
      proof: "The email preference is unchanged.",
    },
    {
      id: "save-fails",
      outcome: "fails",
      observed: "When the preference cannot be saved, the page says so and to try again.",
      proof: "The page does not claim the address is unsubscribed.",
    },
  ],
};
