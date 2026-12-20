/**
 * Not one of the example apps: the platform's own check that `apps/testing` fires account hooks
 * as Executor delivers them.
 */
import { Accounts, Provider } from "apps";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientResponse, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export const Service = Provider.oauth2({
  name: "Service",
  authorizationUrl: "https://service.example/authorize",
  tokenUrl: "https://service.example/token",
  hosts: ["service.example"],
  check: (account) =>
    account.http.get("https://service.example/me").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Struct({ id: Schema.String }))),
      Effect.map((me) => ({ externalId: me.id })),
    ),
});

export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

export const seen: Array<{
  readonly kind: string;
  readonly cause: string;
  readonly label: string | undefined;
  readonly externalId: string | null;
  readonly token: string;
}> = [];

export const ids: Array<{ readonly kind: string; readonly id: string }> = [];

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) =>
    Effect.gen(function* () {
      if (event.account.label === "Slow") return yield* Effect.never;
      ids.push({ kind: "link", id: event.account.id });
      seen.push({
        kind: "link",
        cause: event.cause,
        label: event.account.label,
        externalId: event.account.externalId,
        token: Redacted.value(yield* event.account.accessToken),
      });
    }),
  onUnlink: (event) =>
    Effect.gen(function* () {
      ids.push({ kind: "unlink", id: event.account.id });
      seen.push({
        kind: "unlink",
        cause: event.cause,
        label: event.account.label,
        externalId: event.account.externalId,
        token: Redacted.value(yield* event.account.accessToken),
      });
    }),
});

export const app = HttpRouter.add(
  "GET",
  "/token",
  Effect.gen(function* () {
    const user =
      new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app").searchParams.get(
        "user",
      ) ?? "";
    const account = yield* accounts.user.service.of(user);
    return yield* account.accessToken.pipe(
      Effect.map((token) => HttpServerResponse.text(Redacted.value(token))),
      Effect.catchTag("NotLinked", () =>
        Effect.succeed(HttpServerResponse.text("not linked", { status: 404 })),
      ),
      Effect.orDie,
    );
  }),
);
