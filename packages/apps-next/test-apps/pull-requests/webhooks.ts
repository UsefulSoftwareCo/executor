import { Webhooks } from "apps";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { accounts, settings } from "./accounts.ts";
import { Seen } from "./seen.ts";

const Hook = Schema.Struct({ id: Schema.Number });
const Me = Schema.Struct({ login: Schema.String });
const PullRequestEvent = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.String,
    pull_request: Schema.Struct({ title: Schema.String, html_url: Schema.String }),
    repository: Schema.Struct({ full_name: Schema.String }),
  }),
);

const api = settings.GITHUB_API_URL.pipe(Effect.orDie);

export const pulls = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/github",
  state: Schema.Struct({ hookId: Schema.Number, repository: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  register: ({ account, callbackUrl, secret }) =>
    Effect.gen(function* () {
      const base = yield* api;
      const me = yield* account.http
        .get(`${base}/user`)
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)),
        );
      const repository = `${me.login}/web`;
      const hook = yield* account.http
        .execute(
          HttpClientRequest.post(`${base}/repos/${repository}/hooks`).pipe(
            HttpClientRequest.bodyJsonUnsafe({
              name: "web",
              events: ["pull_request"],
              config: { url: callbackUrl, content_type: "json", secret: Redacted.value(secret) },
            }),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Hook)),
        );
      return { hookId: hook.id, repository };
    }),
  unregister: ({ account, state }) =>
    Effect.flatMap(api, (base) =>
      account.http
        .execute(
          HttpClientRequest.delete(`${base}/repos/${state.repository}/hooks/${state.hookId}`),
        )
        .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.asVoid),
    ),
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const event = yield* Schema.decodeUnknownEffect(PullRequestEvent)(
        new TextDecoder().decode(delivery.body),
      );
      yield* Seen.execute(
        {
          userId: account.userId ?? "",
          title: event.pull_request.title,
          url: event.pull_request.html_url,
          action: event.action,
        },
        { discard: true },
      );
    }),
});
