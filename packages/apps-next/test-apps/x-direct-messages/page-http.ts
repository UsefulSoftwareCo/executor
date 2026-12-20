import { Session } from "apps";
import { Effect, Layer } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { accounts } from "./accounts.ts";
import { Api, NotLinked, Upstream } from "./api.ts";
import { arrivalOf } from "./arrival.ts";
import { conversations, messages } from "./cache.ts";
import { prime } from "./sync.ts";
import { sendAs } from "./tools.ts";

const caller = Effect.gen(function* () {
  const { user } = yield* Session.current.pipe(
    Effect.mapError(() => new HttpApiError.Unauthorized()),
  );
  const account = yield* accounts.user.x.of(user.id);
  return { ownerId: user.id, account };
});

const forPage = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.catch(
      (error: unknown): Effect.Effect<never, HttpApiError.Unauthorized | NotLinked | Upstream> => {
        const tag = (error as { readonly _tag?: string })._tag;
        if (tag === "Unauthorized") return Effect.fail(error as HttpApiError.Unauthorized);
        if (tag === "NotLinked" || tag === "NeedsReconnection")
          return Effect.fail(
            new NotLinked({
              url: (error as { readonly url?: string }).url ?? null,
              message: (error as { readonly message: string }).message,
            }),
          );
        if (tag === "XApiError")
          return Effect.fail(
            new Upstream({ message: (error as { readonly message: string }).message }),
          );
        return Effect.die(error);
      },
    ),
  );

const MessagesHandlers = HttpApiBuilder.group(Api, "messages", (handlers) =>
  handlers
    .handle("conversations", () =>
      forPage(
        Effect.gen(function* () {
          const { ownerId, account } = yield* caller;
          yield* prime(ownerId, account);
          return yield* conversations(ownerId);
        }),
      ),
    )
    .handle("thread", ({ params }) =>
      forPage(
        Effect.gen(function* () {
          const { ownerId, account } = yield* caller;
          yield* prime(ownerId, account);
          return yield* messages(ownerId, params.id, 200);
        }),
      ),
    )
    .handle("arrival", () =>
      Effect.gen(function* () {
        const { user } = yield* Session.current.pipe(
          Effect.mapError(() => new HttpApiError.Unauthorized()),
        );
        return yield* arrivalOf(user.id).pipe(Effect.orDie);
      }),
    )
    .handle("send", ({ payload }) =>
      forPage(
        Effect.gen(function* () {
          const { user } = yield* Session.current.pipe(
            Effect.mapError(() => new HttpApiError.Unauthorized()),
          );
          return yield* sendAs(user.id, payload.participant_id, payload.text);
        }),
      ),
    ),
);

export const PageHttp = HttpApiBuilder.layer(Api).pipe(Layer.provide(MessagesHandlers));
