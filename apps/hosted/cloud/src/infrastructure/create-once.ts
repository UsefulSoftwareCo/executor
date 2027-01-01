import { Cause, Effect } from "effect";

const callDeadline = "3 seconds";

export const createOnce = <P, E, F, G, R>(
  workflow: {
    readonly create: (options: {
      readonly id: string;
      readonly params: P;
    }) => Effect.Effect<unknown, E, R>;
    readonly get: (
      id: string,
    ) => Effect.Effect<
      { readonly status: () => Effect.Effect<{ readonly status: string }, F, R> },
      G,
      R
    >;
  },
  { id, params }: { readonly id: string; readonly params: P },
) =>
  workflow.create({ id, params }).pipe(
    Effect.timeout(callDeadline),
    Effect.asVoid,
    Effect.catchCause((created) =>
      Cause.hasInterrupts(created)
        ? Effect.interrupt
        : workflow.get(id).pipe(
            Effect.flatMap((run) => run.status()),
            Effect.timeout(callDeadline),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed({ status: "unknown" }),
            ),
            Effect.flatMap((state) =>
              state.status === "unknown" ? Effect.fail(Cause.squash(created)) : Effect.void,
            ),
          ),
    ),
  );
