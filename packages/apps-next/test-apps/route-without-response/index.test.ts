import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app, withHeader, withStatus } from "./index.ts";

const get = (tested: Testing.TestApp, path: string) =>
  Effect.gen(function* () {
    const response = yield* tested.fetch(`http://app.test${path}`, { as: "u1" });
    return { status: response.status, text: yield* Effect.promise(() => response.text()) };
  });

it.effect("a route that gives back an effect or a value is answered with what is wrong", () =>
  Effect.gen(function* () {
    const tested = yield* Testing.make(app, { print: "none" });
    expect(yield* get(tested, "/right")).toEqual({
      status: 200,
      text: JSON.stringify([{ id: 1, text: "First" }]),
    });
    const forgotten = yield* get(tested, "/forgotten?token=private");
    expect(forgotten.status).toBe(500);
    expect(forgotten.text).toBe(
      'The handler of GET /forgotten gave back an Effect that nobody ran, not a response. HttpServerResponse.json gives an Effect: write "return yield* HttpServerResponse.json(value)".',
    );
    const plain = yield* get(tested, "/plain");
    expect(plain.status).toBe(500);
    expect(plain.text).toContain("GET /plain gave back an array, not a response");
  }).pipe(Effect.scoped),
);

it.effect("middleware that sets a header or a status doesn't hide it", () =>
  Effect.gen(function* () {
    for (const [changed, status] of [
      [withHeader, 200],
      [withStatus, 202],
    ] as const) {
      const tested = yield* Testing.make(changed, { print: "none" });
      expect((yield* get(tested, "/right")).status).toBe(status);
      const forgotten = yield* get(tested, "/forgotten");
      expect(forgotten.status).toBe(500);
      expect(forgotten.text).toContain('write "return yield* HttpServerResponse.json(value)"');
    }
  }).pipe(Effect.scoped),
);
