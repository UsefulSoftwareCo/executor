// #region hooks
import { Accounts } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub }, app: {} });

const callback = "https://notes.example.com/webhooks/github";
const repositoryHooks = "https://api.github.com/repos/acme/notes/hooks";

const RepositoryHooks = Schema.Array(
  Schema.Struct({
    id: Schema.Number,
    config: Schema.Struct({ url: Schema.optionalKey(Schema.String) }),
  }),
);

const ours = (account: Accounts.Account) =>
  account.http.get(repositoryHooks).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(RepositoryHooks)),
    Effect.map((hooks) => hooks.filter((hook) => hook.config.url === callback)),
  );

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) =>
    Effect.gen(function* () {
      if ((yield* ours(event.account)).length > 0) return;
      yield* event.account.http.execute(
        HttpClientRequest.post(repositoryHooks).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            config: { url: callback, content_type: "json" },
            events: ["push"],
          }),
        ),
      );
    }),
  onUnlink: (event) =>
    Effect.gen(function* () {
      for (const hook of yield* ours(event.account)) {
        yield* event.account.http.execute(
          HttpClientRequest.delete(`${repositoryHooks}/${hook.id}`),
        );
      }
    }),
});
// #endregion hooks
