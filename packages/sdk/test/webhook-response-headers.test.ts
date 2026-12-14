import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { webhookCallback } from "../src/implementation/webhook-http.ts";
import declarations from "./webhook-response-headers.verifies.ts";

const answer = (headers: Record<string, string>) =>
  Effect.gen(function* () {
    const { handler, dispose } = HttpRouter.toWebHandler(
      HttpRouter.add(
        "*",
        "/api/webhooks/:appId/:subscriptionId",
        webhookCallback({
          webhooks: {
            deliver: ({ request }) =>
              Effect.succeed({
                status: 200,
                headers: Object.fromEntries(
                  Object.entries(headers).map(([name, value]) => [
                    name,
                    value.replace("$secret", request.headers["x-hook-secret"] ?? ""),
                  ]),
                ),
                body: "",
              }),
          },
        }),
      ).pipe(Layer.provide(HttpServer.layerServices)),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    return yield* Effect.promise(() =>
      handler(
        new Request("https://executor.example/api/webhooks/app_asana/whk_tasks", {
          method: "POST",
          headers: { "x-hook-secret": "b537207f20cbfa02357cf448134da559" },
        }),
      ),
    );
  });

tests(declarations, {
  "asana-hook-secret": property(
    {},
    () =>
      Effect.gen(function* () {
        const handshake = yield* answer({ "x-hook-secret": "$secret" });
        expect(handshake.status).toBe(200);
        expect(handshake.headers.get("x-hook-secret")).toBe("b537207f20cbfa02357cf448134da559");
        const other = yield* answer({
          "set-cookie": "session=1",
          "content-security-policy": "default-src *",
          "x-app-debug": "1",
        });
        expect(other.headers.get("set-cookie")).toBeNull();
        expect(other.headers.get("x-app-debug")).toBeNull();
        expect(other.headers.get("content-security-policy")).toBe(
          "sandbox; default-src 'none'; frame-ancestors 'none'",
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
