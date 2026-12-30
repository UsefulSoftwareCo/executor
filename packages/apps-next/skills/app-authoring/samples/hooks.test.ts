// #region hooks-test
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import "./hooks.ts";

// A stand-in for GitHub's repository hooks: it keeps what the app registers.
const registered: Array<{ readonly id: number; readonly config: { readonly url: string } }> = [];
const github = HttpClient.make((request) =>
  Effect.gen(function* () {
    if (request.method === "POST") {
      const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
      const hook = JSON.parse(new TextDecoder().decode(body)) as { config: { url: string } };
      registered.push({ id: registered.length + 1, config: hook.config });
      return HttpClientResponse.fromWeb(request, Response.json({ id: registered.length }));
    }
    if (request.method === "DELETE") {
      const id = Number(request.url.split("/").at(-1));
      registered.splice(
        registered.findIndex((hook) => hook.id === id),
        1,
      );
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
    }
    return HttpClientResponse.fromWeb(request, Response.json(registered));
  }),
);

it.effect("registers the webhook once, however often the link hook runs, and removes it", () =>
  Effect.gen(function* () {
    const app = yield* Testing.make(Layer.empty, {
      http: github,
      tokens: { "github:u1": "test-token" },
    });
    yield* app.link("github:u1");
    yield* app.link("github:u1", { cause: "deploy" });
    expect(registered.map((hook) => hook.config.url)).toEqual([
      "https://notes.example.com/webhooks/github",
    ]);
    yield* app.unlink("github:u1");
    expect(registered).toEqual([]);
  }).pipe(Effect.scoped),
);
// #endregion hooks-test
