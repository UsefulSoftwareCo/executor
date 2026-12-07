import type { Blocked } from "../contracts/journey.ts";

const seam =
  "needs a browser-extension stand-in in the journeys harness: the channel uses HTTP reverse long-poll and needs a stand-in client in journeys/src/drivers/; until then, the HTTP routes, Durable Object routing, timeouts, bounds, and auth rules are proven by the package and server invariant tests";

const apiBehaviors = [
  "tools.browser/connect",
  "tools.browser/drive",
  "tools.browser/refuse-limited-grant",
] as const;

export const browserBlocked: ReadonlyArray<Blocked> = [
  ...apiBehaviors.flatMap((behavior) => [
    { behavior, surface: "local-api" as const, seam },
    { behavior, surface: "self-host-api" as const, seam },
    { behavior, surface: "cloud-api" as const, seam },
  ]),
  { behavior: "tools.browser/connect", surface: "self-host-web" as const, seam },
  { behavior: "tools.browser/connect", surface: "cloud-web" as const, seam },
];
