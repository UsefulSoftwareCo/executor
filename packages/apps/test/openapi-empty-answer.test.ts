import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Exit, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { OpenapiOperation } from "../src/contracts/openapi.ts";
import { createRequest } from "../src/implementation/openapi-request.ts";
import declarations from "./openapi-empty-answer.verifies.ts";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const operation = Schema.decodeUnknownSync(OpenapiOperation)({
  name: "messages.send",
  description: "Send a message",
  method: "POST",
  path: "/messages",
  baseUrl: "https://api.example.test",
  openapi: "3.1.0",
  securitySchemes: {},
  request: { parameters: [], security: [], responses: { "200": { description: "Sent" } } },
  input: { type: "object" },
});

const bodiless = [204, 205];

const call = (status: number, contentType: string, body: string) =>
  createRequest({ methods: {}, oauth: [] })
    .call(operation, {}, undefined, [])
    .pipe(
      Effect.provideService(FetchHttpClient.Fetch, () =>
        Promise.resolve(
          new Response(bodiless.includes(status) ? null : body, {
            status,
            headers: { "content-type": contentType },
          }),
        ),
      ),
      Effect.exit,
    );

tests(declarations, {
  "empty-json-is-null": property(
    {
      status: choose([200, 201, 202, ...bodiless]),
      contentType: choose([
        "application/json",
        "application/json; charset=utf-8",
        "application/vnd.api+json",
        "text/json",
      ]),
      blank: choose(["", " ", "\n", "\r\n"]),
      malformed: choose(["{", '{"id":', "OK"]),
    },
    ({ status, contentType, blank, malformed }, context) =>
      Effect.gen(function* () {
        const empty = yield* call(status, contentType, blank);
        if (!Exit.isSuccess(empty) || empty.value !== null)
          return yield* new Violation({
            message: `the HTTP ${status} ${contentType} body ${JSON.stringify(blank)} gave ${JSON.stringify(empty)}, not null`,
          });
        if (bodiless.includes(status)) return;
        context.reached("a status that can have a body");
        const broken = yield* call(status, contentType, malformed);
        if (Exit.isSuccess(broken))
          return yield* new Violation({
            message: `the ${contentType} body ${JSON.stringify(malformed)} gave ${JSON.stringify(broken.value)}, not a failure`,
          });
      }),
    { seed: 20261229, runs: 100, mustReach: ["a status that can have a body"] },
  ),
});
