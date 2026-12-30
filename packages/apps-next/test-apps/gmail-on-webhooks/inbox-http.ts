import { type Accounts, Changes, Session } from "apps";
import { Effect, Layer } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { accounts } from "./accounts.ts";
import { Api } from "./api.ts";
import * as Gmail from "./gmail.ts";
import * as Notes from "./notes.ts";

const unauthorized = () => new HttpApiError.Unauthorized();
const unavailable = () => new HttpApiError.ServiceUnavailable();

const asHttp = <A, R>(
  effect: Effect.Effect<
    A,
    | HttpApiError.Unauthorized
    | Gmail.GmailFailed
    | Accounts.NotLinked
    | Accounts.NeedsReconnection
    | Accounts.AccountUnavailable,
    R
  >,
) =>
  effect.pipe(
    Effect.catchTags({
      GmailFailed: (error) =>
        Effect.andThen(Effect.logWarning(error.message), Effect.fail(unavailable())),
      NotLinked: () => Effect.fail(unauthorized()),
      NeedsReconnection: () => Effect.fail(unauthorized()),
      AccountUnavailable: () => Effect.fail(unavailable()),
    }),
  );

const signedIn = Session.current.pipe(Effect.mapError(unauthorized));

const mailbox = Effect.gen(function* () {
  const { user } = yield* signedIn;
  return { userId: user.id, account: yield* accounts.user.gmail.of(user.id) };
});

const InboxHandlers = HttpApiBuilder.group(Api, "inbox", (handlers) =>
  handlers.handleAll({
    list: ({ query }) =>
      Effect.flatMap(mailbox, ({ account }) =>
        Gmail.search(account, `in:inbox ${query.q ?? ""}`.trim(), 50),
      ).pipe(asHttp),
    read: ({ params }) =>
      Effect.gen(function* () {
        const { userId, account } = yield* mailbox;
        return {
          message: yield* Gmail.get(account, params.id),
          notes: yield* Notes.forMessage(userId, params.id),
        };
      }).pipe(asHttp),
    archive: ({ params }) =>
      Effect.gen(function* () {
        const { account } = yield* mailbox;
        const archived = yield* Gmail.archive(account, params.id);
        yield* Changes.notify;
        return archived;
      }).pipe(asHttp),
    star: ({ params, payload }) =>
      Effect.gen(function* () {
        const { account } = yield* mailbox;
        const changed = yield* Gmail.modify(
          account,
          params.id,
          payload.starred ? { add: ["STARRED"], remove: [] } : { add: [], remove: ["STARRED"] },
        );
        yield* Changes.notify;
        return changed;
      }).pipe(asHttp),
    note: ({ params, payload }) =>
      Effect.gen(function* () {
        const { userId, account } = yield* mailbox;
        const message = yield* Gmail.get(account, params.id);
        return yield* Notes.add(userId, {
          messageId: params.id,
          subject: message.subject,
          text: payload.text,
        });
      }).pipe(asHttp),
  }),
);

export const InboxHttp = HttpApiBuilder.layer(Api).pipe(Layer.provide(InboxHandlers));
