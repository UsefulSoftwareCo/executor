/**
 * A fixture for the runtime's own `fetch`: it sends the caller's token in a header, in the query or
 * in a form, by a client it makes itself, to the address it is given, and answers with what came
 * back.
 */
import { Accounts, Provider } from "apps";
import { Effect, Redacted } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

const Service = Provider.apiKey({ name: "Service", label: "Key", hosts: ["service.example"] });

export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

export const app = HttpRouter.add(
  "GET",
  "/send",
  Effect.gen(function* () {
    const params = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app")
      .searchParams;
    const account = yield* accounts.user.service.of("u1");
    const token = Redacted.value(yield* account.accessToken);
    const target = new URL(params.get("to") ?? "");
    if (params.get("by") === "query") target.searchParams.set("api_key", token);
    const headers = { "x-api-key": token };
    const send: Effect.Effect<string, unknown, HttpClient.HttpClient> =
      params.get("client") === "effect"
        ? Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) =>
            Effect.flatMap(
              client.execute(HttpClientRequest.get(target.href, { headers })),
              (response) => response.text,
            ),
          )
        : Effect.tryPromise(async () => {
            const form = new FormData();
            form.set("file", new File([token], "note.txt"));
            const response = await fetch(
              target.href,
              params.get("by") === "form" ? { method: "POST", body: form } : { headers },
            );
            return response.text();
          });
    return HttpServerResponse.jsonUnsafe(
      yield* send.pipe(
        Effect.map((text) => ({ text })),
        Effect.catch((error) => {
          const cause: unknown = (error as { readonly cause?: unknown }).cause;
          return Effect.succeed({ error: `${String(error)} ${String(cause)}` });
        }),
      ),
    );
  }),
);
