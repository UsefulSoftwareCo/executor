import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "./index.ts";

const document = {
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: "https://api.shop.example.test/v1" }],
  paths: {
    "/customers": {
      get: {
        operationId: "GetCustomers",
        summary: "List customers",
        responses: { "200": { description: "Customers" } },
      },
    },
  },
};
const token = "token-the-service-repeats";
const said = `words of the service's own, with ${token}`;
const bodies = [
  { message: said, code: "bad_request" },
  { error: { message: said, type: "invalid_request" } },
  { title: "Refused", detail: said },
  { error: "invalid_request", error_description: said },
  { error: said },
];
const kinds = {
  400: "failed",
  403: "forbidden",
  422: "failed",
  429: "rate_limited",
  500: "unavailable",
};

it.effect(
  "a refusal the document does not describe is reported by its kind and status, and what the service said in it reaches neither the answer nor the log",
  () =>
    Effect.gen(function* () {
      for (const [status, kind] of Object.entries(kinds))
        for (const body of bodies)
          yield* Effect.gen(function* () {
            const http = HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  request.url.endsWith("/openapi.json")
                    ? Response.json(document)
                    : Response.json(body, { status: Number(status) }),
                ),
              ),
            );
            const shop = yield* Testing.make(app, {
              http,
              tokens: { "shop:ada": token },
              print: "none",
            });
            const called = yield* shop.callTool("shop.GetCustomers", {}, { as: "ada" });
            expect(called).toMatchObject({
              isError: true,
              text: `Calling shop.GetCustomers on the API under "shop" failed (${kind})`,
              structured: { kind, status: Number(status) },
            });
            expect(JSON.stringify([called, yield* shop.logs])).not.toContain(
              "words of the service",
            );
          }).pipe(Effect.scoped);
    }),
);
