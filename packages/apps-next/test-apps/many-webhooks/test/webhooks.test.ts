import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app, received } from "../index.ts";

interface Hook {
  readonly id: string;
  readonly token: string;
  readonly url: string;
  readonly secret: string;
}

const provider = () => {
  const hooks: Array<Hook> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const token = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const body = request.body;
      const sent = JSON.parse(
        body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
      ) as { url: string; secret: string };
      const hook = {
        id: `hook-${hooks.length + 1}`,
        token,
        url: sent.url,
        secret: sent.secret,
      };
      hooks.push(hook);
      return HttpClientResponse.fromWeb(request, Response.json({ id: hook.id }));
    }),
  );
  return { http, hooks };
};

it.effect(
  "a Provider.many slot gets one subscription per linked account, each delivery is handled with its own account, and an ended one takes nothing",
  () =>
    Effect.gen(function* () {
      received.length = 0;
      const service = provider();
      const viewer = yield* Testing.make(app, {
        http: service.http,
        tokens: { "hooks:u1#acc-work": "work-key", "hooks:u1#acc-home": "home-key" },
        appUrl: "https://many.example.com",
      });
      yield* viewer.link("hooks:u1#acc-work");
      yield* viewer.link("hooks:u1#acc-home");
      expect(service.hooks.map((hook) => hook.token)).toEqual(["work-key", "home-key"]);
      const [work, home] = service.hooks;
      expect(work!.url).not.toBe(home!.url);
      const deliver = (hook: Hook, text: string, secret = hook.secret) =>
        viewer.fetch(new URL(hook.url).pathname, {
          init: {
            method: "POST",
            headers: {
              "content-length": String(new TextEncoder().encode(text).byteLength),
              "x-signature": `sha256=${createHmac("sha256", secret).update(text).digest("hex")}`,
            },
            body: text,
          },
        });
      expect((yield* deliver(work!, "to work")).status).toBe(204);
      expect((yield* deliver(home!, "to home")).status).toBe(204);
      expect(
        (yield* deliver(work!, "signed with home's secret", home!.secret)).status,
        "one account's secret does not sign for another's address",
      ).toBe(401);
      yield* viewer.endLink("hooks:u1#acc-work");
      expect((yield* deliver(work!, "to work after it ended")).status).toBe(410);
      expect((yield* deliver(home!, "to home again")).status).toBe(204);
      expect(received).toEqual([
        { accountId: "acc-work", body: "to work" },
        { accountId: "acc-home", body: "to home" },
        { accountId: "acc-home", body: "to home again" },
      ]);
    }).pipe(Effect.scoped),
);
