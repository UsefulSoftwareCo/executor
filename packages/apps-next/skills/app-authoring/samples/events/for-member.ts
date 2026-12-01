// #region for-member
import { Accounts, McpServer, Webhooks } from "apps";
import { GitHub } from "apps/providers/github";
import { Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

export const accounts = Accounts.declare({ user: { github: GitHub } });

export const PullRequestOpened = McpServer.event("pull_request.opened", {
  description: "A pull request was opened on one of your repositories.",
  payload: Schema.Struct({ repository: Schema.String, title: Schema.String }),
  filters: ["repository"],
});

const Delivery = Schema.fromJsonString(
  Schema.Struct({
    action: Schema.String,
    repository: Schema.Struct({ full_name: Schema.String }),
    pull_request: Schema.Struct({ title: Schema.String }),
  }),
);

export const PullRequests = Webhooks.make({
  account: accounts.user.github,
  path: "/webhooks/github",
  state: Schema.Struct({ hookId: Schema.Number, repository: Schema.String }),
  signature: Webhooks.hmacSha256({ header: "x-hub-signature-256", prefix: "sha256=" }),
  id: ({ headers }) => headers["x-github-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    account.http
      .execute(
        HttpClientRequest.post("https://api.github.com/repos/acme/web/hooks").pipe(
          HttpClientRequest.bodyJsonUnsafe({
            events: ["pull_request"],
            config: { url: callbackUrl, content_type: "json", secret: Redacted.value(secret) },
          }),
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.Number }))),
        Effect.map((hook) => ({ hookId: hook.id, repository: "acme/web" })),
      ),
  unregister: ({ account, state }) =>
    account.http
      .del(`https://api.github.com/repos/${state.repository}/hooks/${state.hookId}`)
      .pipe(Effect.asVoid),
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const event = yield* Schema.decodeUnknownEffect(Delivery)(
        new TextDecoder().decode(delivery.body),
      );
      if (event.action !== "opened") return;
      // The repository is this member's: the event is for them alone.
      yield* PullRequestOpened.emit(
        { repository: event.repository.full_name, title: event.pull_request.title },
        { id: delivery.headers["x-github-delivery"] ?? "", member: account.userId },
      );
    }),
});

const Mcp = McpServer.events(PullRequestOpened).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "pull-requests",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(PullRequests, Mcp);
// #endregion for-member
