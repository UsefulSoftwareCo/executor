import { Webhooks } from "apps";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { accounts, settings } from "./accounts.ts";
import { PullRequestOpened } from "./events.ts";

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

class RecordFailed extends Schema.TaggedError<RecordFailed>()("RecordFailed", {
  title: Schema.String,
}) {}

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
      const sql = yield* SqlClient.SqlClient;
      const deliveryId = delivery.headers["x-github-delivery"];
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO pull_requests (delivery_id, user_id, title, url, action)
            VALUES (${deliveryId ?? null}, ${account.userId ?? ""}, ${event.pull_request.title}, ${event.pull_request.html_url}, ${event.action})
            ON CONFLICT (delivery_id) DO NOTHING`;
          if (event.action === "opened")
            yield* PullRequestOpened.emit(
              {
                repository: event.repository.full_name,
                title: event.pull_request.title,
                url: event.pull_request.html_url,
              },
              { ...(deliveryId === undefined ? {} : { id: deliveryId }), member: account.userId },
            );
          if (event.pull_request.title.startsWith("[fail]"))
            return yield* Effect.fail(new RecordFailed({ title: event.pull_request.title }));
        }),
      );
    }),
});
