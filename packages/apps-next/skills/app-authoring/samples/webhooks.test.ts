// #region webhooks-test
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app } from "./webhooks.ts";

it.effect("a signed delivery reaches handle, and a wrongly signed one is refused", () =>
  Effect.gen(function* () {
    // Answer as GitHub does: who the account is, and the hook register creates, keeping its
    // address and secret.
    const registered: Array<{ url: string; secret: string }> = [];
    const github = HttpClient.make((request) =>
      Effect.sync(() => {
        const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
        if (request.method === "GET" && request.url.endsWith("/user"))
          return answer(Response.json({ id: 1, login: "grace" }));
        const body = request.body;
        if (request.method !== "POST" || body._tag !== "Uint8Array")
          return answer(new Response(null, { status: 404 }));
        const sent = JSON.parse(new TextDecoder().decode(body.body)) as {
          config: { url: string; secret: string };
        };
        registered.push(sent.config);
        return answer(Response.json({ id: 1 }, { status: 201 }));
      }),
    );
    const pulls = yield* Testing.make(app, {
      http: github,
      tokens: { "github:u1": "test-token" },
      appUrl: "https://pulls.example.com",
    });
    yield* pulls.link("github:u1");
    const hook = registered[0]!;

    // Send a delivery as GitHub does: to the subscription's own path, signed with its secret.
    const deliver = (text: string, secret: string) =>
      pulls.fetch(new URL(hook.url).pathname, {
        init: {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(new TextEncoder().encode(text).byteLength),
            "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(text).digest("hex")}`,
          },
          body: text,
        },
      });
    expect((yield* deliver('{"action":"opened"}', hook.secret)).status).toBe(204);
    expect((yield* deliver('{"action":"opened"}', "a guessed secret")).status).toBe(401);
  }).pipe(Effect.scoped),
);
// #endregion webhooks-test
