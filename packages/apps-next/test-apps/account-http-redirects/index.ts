/**
 * Not one of the example apps: the platform's own check that `account.http` keeps to the account's
 * declared hosts on every redirect hop.
 */
import { Accounts, Provider } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

export const Service = Provider.apiKey({
  name: "Redirecting service",
  label: "API key",
  hosts: ["api.service.example", "files.service.example"],
});

export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

export const app = HttpRouter.add(
  "GET",
  "/fetch",
  Effect.gen(function* () {
    const params = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app")
      .searchParams;
    const account = yield* accounts.user.service.of(params.get("user") ?? "");
    return yield* account.http
      .get(`https://api.service.example${params.get("path") ?? "/"}`, {
        headers: { "x-workspace": "workspace-1", accept: "text/plain", "user-agent": "app/key-u1" },
      })
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (body) =>
            HttpServerResponse.jsonUnsafe({ status: response.status, body }),
          ),
        ),
        Effect.catch((error: { readonly _tag?: string }) =>
          Effect.succeed(HttpServerResponse.jsonUnsafe({ error: error._tag ?? "unknown" })),
        ),
      );
  }),
);
