import type { Blocked } from "../contracts/journey.ts";

const seam =
  "The journeys harness needs an extension client in journeys/src/drivers/ that can poll over HTTP, rotate a Cloud WebSocket, and advertise timed access on a controlled clock. Package and server invariants exercise routing, rotation, credential availability, and argument validation.";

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
