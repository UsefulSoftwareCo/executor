import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Exit } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "./check.ts";

const notesApi = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      request.headers["authorization"] === "Bearer good-key"
        ? Response.json({ id: "n-1", name: "Ada", email: "ada@example.com" })
        : new Response("unauthorized", { status: 401 }),
    ),
  ),
);

// #region check-test
it.effect("links an account its check accepts, and refuses one it calls unauthorized", () =>
  Effect.gen(function* () {
    const notes = yield* Testing.make(app, {
      http: notesApi,
      tokens: { "notes:u1": "good-key", "notes:u2": "bad-key" },
    });
    expect(yield* notes.link("notes:u1")).toMatchObject({ status: "ok" });
    const refused = yield* Effect.exit(notes.link("notes:u2"));
    expect(refused).toEqual(
      Exit.fail(
        new Testing.AccountCheckRefused({
          account: "notes:u2",
          kind: "unauthorized",
          message: "The service answered 401.",
        }),
      ),
    );
  }).pipe(Effect.scoped),
);
// #endregion check-test
