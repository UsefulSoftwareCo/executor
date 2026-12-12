import { Accounts, Provider, Session, Settings } from "apps";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { Api, type Note } from "./api.ts";

const GitHub = Provider.oauth2({
  name: "GitHub",
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  scopes: ["read:user"],
  hosts: ["api.github.com"],
});

export const accounts = Accounts.declare({ user: { github: GitHub } });

export const settings = Settings.declare({
  GREETING: Settings.text("Greeting", { default: "Hello" }),
});

const signedIn = Session.current.pipe(Effect.mapError(() => new HttpApiError.Unauthorized()));

const githubLogin = Effect.gen(function* () {
  const github = yield* accounts.user.github.mine;
  const response = yield* github.http.get("https://api.github.com/user");
  const me = yield* HttpClientResponse.schemaBodyJson(Schema.Struct({ login: Schema.String }))(
    response,
  );
  return me.login;
}).pipe(Effect.option, Effect.map(Option.getOrNull));

const NotesHandlers = HttpApiBuilder.group(
  Api,
  "notes",
  Effect.fn(function* (handlers) {
    const sql = yield* SqlClient.SqlClient;
    return handlers.handleAll({
      list: ({ query }) =>
        Effect.gen(function* () {
          const { user } = yield* signedIn;
          const search = query.q?.trim() ?? "";
          return yield* (
            search === ""
              ? sql<Note>`SELECT id, text, created_at FROM notes WHERE user_id = ${user.id} ORDER BY id`
              : sql<Note>`SELECT notes.id, notes.text, notes.created_at FROM notes_search
                  JOIN notes ON notes.id = notes_search.rowid
                  WHERE notes_search MATCH ${search} AND notes.user_id = ${user.id}
                  ORDER BY rank`
          ).pipe(Effect.orDie);
        }),
      add: ({ payload }) =>
        Effect.gen(function* () {
          const { user } = yield* signedIn;
          const now = yield* Clock.currentTimeMillis;
          const rows = yield* sql<Note>`
            INSERT INTO notes (user_id, text, created_at) VALUES (${user.id}, ${payload.text}, ${now})
            RETURNING id, text, created_at`.pipe(Effect.orDie);
          return rows[0]!;
        }),
      profile: () =>
        Effect.gen(function* () {
          yield* signedIn;
          const greeting = yield* Effect.orDie(
            Effect.gen(function* () {
              return yield* settings.GREETING;
            }),
          );
          return { greeting, github: yield* githubLogin };
        }),
    });
  }),
);

export const app = HttpApiBuilder.layer(Api).pipe(Layer.provide(NotesHandlers));
