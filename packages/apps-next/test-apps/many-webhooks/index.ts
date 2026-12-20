import { Accounts, Provider, Webhooks } from "apps";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

const Hooks = Provider.apiKey({ name: "Hooks", label: "API key", hosts: ["hooks.example"] });

export const accounts = Accounts.declare({ user: { hooks: Provider.many(Hooks) } });

export const received: Array<{ readonly accountId: string; readonly body: string }> = [];

const Created = Schema.Struct({ id: Schema.String });

export const app = Layer.mergeAll(
  Webhooks.make({
    account: accounts.user.hooks,
    path: "/webhooks/hooks",
    state: Schema.Struct({ hookId: Schema.String }),
    signature: Webhooks.hmacSha256({ header: "x-signature", prefix: "sha256=" }),
    register: ({ account, callbackUrl, secret }) =>
      account.http
        .execute(
          HttpClientRequest.post("https://hooks.example/hooks").pipe(
            HttpClientRequest.bodyJsonUnsafe({ url: callbackUrl, secret: Redacted.value(secret) }),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Created)),
          Effect.map((created) => ({ hookId: created.id })),
        ),
    unregister: () => Effect.void,
    handle: ({ account, delivery }) =>
      Effect.sync(() => {
        received.push({ accountId: account.id, body: new TextDecoder().decode(delivery.body) });
      }),
  }),
);
