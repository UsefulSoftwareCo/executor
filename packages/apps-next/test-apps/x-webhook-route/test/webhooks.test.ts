import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app } from "../index.ts";

const clientSecret = "x-client-secret";

const x = () => {
  const webhooks: Array<{ id: string; url: string }> = [];
  const subscriptions: Array<{ id: string; userId: string; token: string; deleted: boolean }> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const token = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
      const sent = () => {
        const body = request.body;
        return JSON.parse(
          body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
        ) as Record<string, unknown>;
      };
      if (url.pathname === "/2/webhooks" && token === "app-bearer") {
        if (request.method === "GET") return answer(Response.json({ data: webhooks }));
        const hook = { id: `wh-${webhooks.length + 1}`, url: sent()["url"] as string };
        webhooks.push(hook);
        return answer(Response.json({ data: { ...hook, valid: true } }));
      }
      if (url.pathname === "/2/activity/subscriptions" && request.method === "POST") {
        const body = sent() as { filter: { user_id: string } };
        const subscription = {
          id: `sub-${subscriptions.length + 1}`,
          userId: body.filter.user_id,
          token,
          deleted: false,
        };
        subscriptions.push(subscription);
        return answer(
          Response.json({ data: { subscription: { subscription_id: subscription.id } } }),
        );
      }
      const removing = /^\/2\/activity\/subscriptions\/(.+)$/u.exec(url.pathname);
      if (removing !== null && request.method === "DELETE") {
        const subscription = subscriptions.find((entry) => entry.id === removing[1]);
        if (subscription !== undefined) subscription.deleted = true;
        return answer(Response.json({ data: { deleted: true } }));
      }
      return answer(new Response("not found", { status: 404 }));
    }),
  );
  return { http, webhooks, subscriptions };
};

const dm = (userId: string, id: string, text: string) =>
  JSON.stringify({
    data: {
      event_type: "dm.received",
      filter: { user_id: userId },
      payload: {
        direct_message_events: [
          { id, message_create: { sender_id: "999", message_data: { text } } },
        ],
      },
    },
  });

const setUp = Effect.gen(function* () {
  const service = x();
  const inbox = yield* Testing.make(app, {
    http: service.http,
    tokens: { "x:u1": "u1-token", "x:u2": "u2-token", xApp: "app-bearer" },
    migrations: new URL("../migrations", import.meta.url),
    appUrl: "https://inbox.example.com",
    settings: { X_CLIENT_SECRET: clientSecret },
  });
  const deliver = (body: string, key = clientSecret) =>
    inbox.fetch("/webhooks/x", {
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(new TextEncoder().encode(body).byteLength),
          "x-twitter-webhooks-signature-oauth2": `sha256=${createHmac("sha256", key).update(body).digest("base64")}`,
        },
        body,
      },
    });
  const mine = (userId: string) =>
    Effect.map(inbox.callTool("my_messages", {}, { as: userId }), (result) =>
      (result.structured as Array<{ text: string }>).map((row) => row.text),
    );
  yield* inbox.link("x:u1", { externalId: "111" });
  yield* inbox.link("x:u2", { externalId: "222" });
  return { service, inbox, deliver, mine };
});

it.effect(
  "two members share the app's one webhook, each with their own subscription, and X's CRC is answered with the app's secret",
  () =>
    Effect.gen(function* () {
      const { service, inbox } = yield* setUp;
      yield* inbox.redeploy;
      expect(service.webhooks).toEqual([
        { id: "wh-1", url: "https://inbox.example.com/webhooks/x" },
      ]);
      expect(service.subscriptions.map((entry) => [entry.userId, entry.token])).toEqual([
        ["111", "u1-token"],
        ["222", "u2-token"],
      ]);
      const crc = yield* inbox.fetch("/webhooks/x?crc_token=abc");
      expect(crc.status).toBe(200);
      expect(JSON.parse(yield* Effect.promise(() => crc.text()))).toEqual({
        response_token: `sha256=${createHmac("sha256", clientSecret).update("abc").digest("base64")}`,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a delivery reaches only the member whose X account it names, and a wrongly signed one is refused before it is parsed",
  () =>
    Effect.gen(function* () {
      const { inbox, deliver, mine } = yield* setUp;
      expect((yield* deliver(dm("111", "e1", "for the first member"))).status).toBe(204);
      expect((yield* deliver(dm("222", "e2", "for the second member"))).status).toBe(204);
      expect((yield* deliver(dm("333", "e3", "for nobody linked"))).status).toBe(204);
      expect((yield* deliver("not JSON", "a guessed secret")).status).toBe(401);
      yield* inbox.settle;
      expect(yield* mine("u1")).toEqual(["for the first member"]);
      expect(yield* mine("u2")).toEqual(["for the second member"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "unlinking unsubscribes that member at X, and their deliveries stop reaching the app's records",
  () =>
    Effect.gen(function* () {
      const { service, inbox, deliver, mine } = yield* setUp;
      yield* inbox.unlink("x:u1");
      expect(service.subscriptions.map((entry) => [entry.userId, entry.deleted])).toEqual([
        ["111", true],
        ["222", false],
      ]);
      expect((yield* deliver(dm("111", "e4", "after unlinking"))).status).toBe(204);
      expect((yield* deliver(dm("222", "e5", "still linked"))).status).toBe(204);
      yield* inbox.settle;
      expect(yield* mine("u1")).toEqual([]);
      expect(yield* mine("u2")).toEqual(["still linked"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a delivery naming an account whose link has ended reaches nobody, even before its unlink hook has run",
  () =>
    Effect.gen(function* () {
      const { inbox, deliver, mine } = yield* setUp;
      expect((yield* deliver(dm("111", "dm-before", "before"))).status).toBe(204);
      yield* inbox.endLink("x:u1");
      expect((yield* deliver(dm("111", "dm-after", "after the link ended"))).status).toBe(204);
      expect((yield* deliver(dm("222", "dm-other", "for u2"))).status).toBe(204);
      yield* inbox.settle;
      expect(yield* mine("u1"), "nothing after the link ended").toEqual(["before"]);
      expect(yield* mine("u2")).toEqual(["for u2"]);
    }).pipe(Effect.scoped),
);
