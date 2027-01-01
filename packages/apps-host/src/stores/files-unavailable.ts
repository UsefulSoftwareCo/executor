import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import type { FileStore } from "../node/host-client.ts";

export const filesUnavailable = (host: string): FileStore => ({
  handle: () =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          ok: false,
          error: {
            reason: "Unavailable",
            message: `An app's files are not available on ${host} yet.`,
          },
        },
        { status: 501, headers: { "x-apps-host-error": "1" } },
      ),
    ),
  removeApp: () => Effect.succeed(true),
});
