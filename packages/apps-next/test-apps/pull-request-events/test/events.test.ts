import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app } from "../index.ts";

interface Hook {
  readonly url: string;
  readonly secret: string;
}

const github = () => {
  const hooks: Array<Hook> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
      if (request.method === "GET" && url.pathname === "/user")
        return answer(Response.json({ login: "asha" }));
      if (request.method === "POST" && url.pathname === "/repos/asha/web/hooks") {
        const body = request.body;
        const sent = JSON.parse(
          body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
        ) as { config: { url: string; secret: string } };
        hooks.push({ url: sent.config.url, secret: sent.config.secret });
        return answer(Response.json({ id: hooks.length }, { status: 201 }));
      }
      return answer(new Response("not found", { status: 404 }));
    }),
  );
  return { http, hooks };
};

const opened = (title: string) =>
  JSON.stringify({
    action: "opened",
    number: 7,
    pull_request: { title, html_url: `https://github.com/asha/web/pull/7` },
    repository: { full_name: "asha/web" },
  });

const setUp = Effect.gen(function* () {
  const service = github();
  const viewer = yield* Testing.make(app, {
    http: service.http,
    tokens: { "github:u1": "gh-u1" },
    migrations: new URL("../migrations", import.meta.url),
    appUrl: "https://pulls.example.com",
  });
  yield* viewer.link("github:u1");
  const hook = service.hooks[0]!;
  const deliver = (body: string, deliveryId: string) =>
    viewer.fetch(new URL(hook.url).pathname, {
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(new TextEncoder().encode(body).byteLength),
          "x-github-delivery": deliveryId,
          "x-hub-signature-256": `sha256=${createHmac("sha256", hook.secret).update(body).digest("hex")}`,
        },
        body,
      },
    });
  const events = Effect.gen(function* () {
    const [outbox] = yield* viewer.sql<{ n: number }>`
      SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'apps_event_outbox'`;
    if (outbox!.n === 0) return [];
    return yield* viewer.sql<{
      name: string;
      event_id: string;
      data: string;
      member: string | null;
    }>`SELECT name, event_id, data, member FROM apps_event_outbox ORDER BY seq`;
  });
  const recorded = viewer.sql<{ title: string }>`SELECT title FROM pull_requests ORDER BY id`;
  return { viewer, deliver, events, recorded };
});

it.effect(
  "a signed delivery records the pull request and emits the declared event, in one transaction",
  () =>
    Effect.gen(function* () {
      const { viewer, deliver, events, recorded } = yield* setUp;
      expect((yield* deliver(opened("Faster search"), "delivery-1")).status).toBe(204);
      yield* viewer.settle;
      expect(yield* recorded).toEqual([{ title: "Faster search" }]);
      const emitted = yield* events;
      expect(emitted.map(({ name, event_id, member }) => ({ name, event_id, member }))).toEqual([
        { name: "pull_request.opened", event_id: "delivery-1", member: "u1" },
      ]);
      expect(JSON.parse(emitted[0]!.data)).toEqual({
        repository: "asha/web",
        title: "Faster search",
        url: "https://github.com/asha/web/pull/7",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a delivery whose transaction fails after emitting records nothing and emits nothing",
  () =>
    Effect.gen(function* () {
      const { viewer, deliver, events, recorded } = yield* setUp;
      expect((yield* deliver(opened("[fail] Dark mode"), "delivery-2")).status).toBe(500);
      yield* viewer.settle;
      expect(yield* recorded, "the row is rolled back").toEqual([]);
      expect(yield* events, "the event is rolled back with it").toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("GitHub delivering the same delivery twice is one event", () =>
  Effect.gen(function* () {
    const { viewer, deliver, events, recorded } = yield* setUp;
    expect((yield* deliver(opened("Faster search"), "delivery-3")).status).toBe(204);
    expect((yield* deliver(opened("Faster search"), "delivery-3")).status).toBe(204);
    yield* viewer.settle;
    expect(yield* recorded).toEqual([{ title: "Faster search" }]);
    expect(
      (yield* events).map((row) => row.event_id),
      "one event for one delivery id",
    ).toEqual(["delivery-3"]);
  }).pipe(Effect.scoped),
);
