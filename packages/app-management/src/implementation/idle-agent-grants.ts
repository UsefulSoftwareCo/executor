import { Effect } from "effect";

export interface AgentGrantExpiry<E = unknown> {
  readonly batch: number;
  readonly page: (
    after: string | null,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: string; readonly userId: string }>, E>;
  readonly expire: (
    ids: ReadonlyArray<string>,
    apply: boolean,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: string; readonly outcome: string }>, E>;
}

type GrantPage = ReadonlyArray<{ readonly id: string; readonly userId: string }>;

const eachPage = <G, E, R>(
  grants: AgentGrantExpiry<G>,
  visit: (page: GrantPage) => Effect.Effect<void, E, R>,
): Effect.Effect<void, G | E, R> =>
  grants.page(null).pipe(
    Effect.flatMap(function next(page): Effect.Effect<void, G | E, R> {
      const last = page.at(-1);
      if (last === undefined) return Effect.void;
      return visit(page).pipe(
        Effect.andThen(
          page.length < grants.batch
            ? Effect.void
            : grants.page(last.id).pipe(Effect.flatMap(next)),
        ),
      );
    }),
  );

export const expireIdleAgentGrants = <E>(grants: AgentGrantExpiry<E>) =>
  Effect.gen(function* () {
    const outcomes: Record<string, number> = {};
    yield* eachPage(grants, (page) =>
      grants
        .expire(
          page.map((grant) => grant.id),
          true,
        )
        .pipe(
          Effect.map((results) => {
            for (const result of results)
              outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
          }),
        ),
    );
    yield* Effect.logInfo("Idle agent grant expiry finished", outcomes);
  }).pipe(Effect.withSpan("job.agent-grants.expire"));
