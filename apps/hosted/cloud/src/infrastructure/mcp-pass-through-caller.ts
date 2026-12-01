import { Effect } from "effect";

export const passThroughUnavailable = () =>
  new Response(
    JSON.stringify({
      error: "AppHostUnavailable",
      message: "The app host could not take this request. Try again shortly.",
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );

export const passWithCaller = <Caller, E1, R1, E2, R2>(
  caller: Effect.Effect<Caller, E1, R1>,
  pass: (caller: Caller) => Effect.Effect<Response, E2, R2>,
) =>
  caller.pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) =>
        Effect.logError("The MCP pass-through could not name its caller", { cause }).pipe(
          Effect.as(passThroughUnavailable()),
        ),
      onSuccess: (named) =>
        pass(named).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("The MCP pass-through could not forward the call to the app", {
              cause,
            }).pipe(Effect.as(passThroughUnavailable())),
          ),
        ),
    }),
  );
