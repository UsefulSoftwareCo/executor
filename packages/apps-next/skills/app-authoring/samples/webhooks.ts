// #region per-account
import { Accounts, Webhooks } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub } });

const Hook = Schema.Struct({ id: Schema.Number });

// Each member who links GitHub gets one hook on their own repository, with its own address and
// secret. Linking again, after a deploy or a retry, registers nothing new.
export const PullRequests = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/github",
  state: Schema.Struct({ hookId: Schema.Number, repository: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  // GitHub sends a delivery again with the same id: with it, handle runs once per delivery.
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    Effect.gen(function* () {
      const repository = "acme/web";
      const hook = yield* account.http
        .execute(
          HttpClientRequest.post(`https://api.github.com/repos/${repository}/hooks`).pipe(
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
    account.http
      .del(`https://api.github.com/repos/${state.repository}/hooks/${state.hookId}`)
      .pipe(Effect.asVoid),
  // Runs only after the signature over the raw bytes checked. Start a workflow and return.
  handle: ({ account, delivery }) =>
    Effect.log(`${delivery.body.byteLength} bytes for ${account.userId}`),
});

export const app = Layer.mergeAll(PullRequests);
// #endregion per-account
