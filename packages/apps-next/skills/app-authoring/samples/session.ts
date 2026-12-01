// #region session
import { Session } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

// The caller of the current request. In a scheduled job or a workflow there is none.
export const Me = HttpRouter.add(
  "GET",
  "/me",
  Session.current.pipe(
    Effect.map((session) =>
      HttpServerResponse.jsonUnsafe({
        id: session.user.id,
        organization: session.organization.id,
        role: session.role ?? null,
      }),
    ),
    Effect.catchTag("NoSession", (error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error.message }, { status: 401 })),
    ),
  ),
);
// #endregion session
