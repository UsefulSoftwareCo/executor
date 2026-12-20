// #region upstream
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "./accounts.ts";

// Answer as Gmail does. The app's own requests, and every linked account's http, go through it.
const fakeGmail = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      request.headers["authorization"] === "Bearer test-token-u1"
        ? Response.json({ emailAddress: "u1@example.com", messagesTotal: 3 })
        : new Response("unauthorized", { status: 401 }),
    ),
  ),
);

it.effect("reads the caller's inbox through their linked account", () =>
  Effect.gen(function* () {
    const inbox = yield* Testing.make(app, {
      http: fakeGmail,
      tokens: { "gmail:u1": "test-token-u1", slack: "xoxb-test" },
      settings: { SIGNING_SECRET: "test-secret" },
    });
    const call = yield* inbox.callTool("inbox_size", {}, { as: "u1" });
    expect(call.structured).toEqual({ email: "u1@example.com", messages: 3 });
  }).pipe(Effect.scoped),
);
// #endregion upstream
