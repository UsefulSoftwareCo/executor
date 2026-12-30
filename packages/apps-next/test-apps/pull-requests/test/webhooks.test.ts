import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { createHmac } from "node:crypto";
import { app } from "../index.ts";

interface Hook {
  readonly id: number;
  readonly token: string;
  readonly url: string;
  readonly secret: string;
  deleted: boolean;
}

const github = () => {
  const hooks: Array<Hook> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const token = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
      const logins: Record<string, string> = { "gh-u1": "asha", "gh-u2": "bo" };
      if (request.method === "GET" && url.pathname === "/user")
        return answer(Response.json({ login: logins[token] ?? "nobody" }));
      const creating = /^\/repos\/([^/]+)\/web\/hooks$/u.exec(url.pathname);
      if (request.method === "POST" && creating !== null) {
        if (logins[token] !== creating[1]) return answer(new Response(null, { status: 404 }));
        const body = request.body;
        const sent = JSON.parse(
          body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
        ) as { config: { url: string; secret: string } };
        const hook = {
          id: hooks.length + 1,
          token,
          url: sent.config.url,
          secret: sent.config.secret,
          deleted: false,
        };
        hooks.push(hook);
        return answer(Response.json({ id: hook.id }, { status: 201 }));
      }
      const deleting = /^\/repos\/[^/]+\/web\/hooks\/(\d+)$/u.exec(url.pathname);
      if (request.method === "DELETE" && deleting !== null) {
        const hook = hooks.find((entry) => entry.id === Number(deleting[1]));
        if (hook === undefined || hook.token !== token)
          return answer(new Response(null, { status: 404 }));
        hook.deleted = true;
        return answer(new Response(null, { status: 204 }));
      }
      return answer(new Response("not found", { status: 404 }));
    }),
  );
  return { http, hooks };
};

const opened = (title: string) =>
  JSON.stringify({
    action: "opened",
    number: 1,
    pull_request: { title, html_url: `https://github.com/acme/web/pull/${title.length}` },
    repository: { full_name: "acme/web" },
  });

const tokens = { "github:u1": "gh-u1", "github:u2": "gh-u2" };

const setUp = (linked: Readonly<Record<string, string>> = tokens) =>
  Effect.gen(function* () {
    const service = github();
    const viewer = yield* Testing.make(app, {
      http: service.http,
      tokens: linked,
      migrations: new URL("../migrations", import.meta.url),
      appUrl: "https://pulls.example.com",
    });
    const deliver = (hook: Hook, body: string, secret = hook.secret) =>
      viewer.fetch(new URL(hook.url).pathname, {
        init: {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(new TextEncoder().encode(body).byteLength),
            "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
          },
          body,
        },
      });
    const seen = viewer.sql<{ user_id: string; title: string }>`
    SELECT user_id, title FROM pull_requests ORDER BY id`;
    return { service, viewer, deliver, seen };
  });

it.effect(
  "linking registers one hook, and deploys and retried deliveries do not register another",
  () =>
    Effect.gen(function* () {
      const { service, viewer } = yield* setUp({ "github:u1": "gh-u1" });
      yield* viewer.link("github:u1");
      yield* viewer.redeploy;
      yield* viewer.link("github:u1", { cause: "deploy" });
      expect(service.hooks.map((hook) => [hook.token, hook.deleted])).toEqual([["gh-u1", false]]);
      expect(service.hooks[0]!.url).toMatch(
        /^https:\/\/pulls\.example\.com\/webhooks\/github\/[0-9a-f]{32}$/u,
      );
      expect(service.hooks[0]!.secret).toMatch(/^[0-9a-f]{64}$/u);
    }).pipe(Effect.scoped),
);

it.effect(
  "a signed delivery reaches the member whose hook it is, and another member's is separate",
  () =>
    Effect.gen(function* () {
      const { service, viewer, deliver, seen } = yield* setUp();
      yield* viewer.link("github:u1");
      yield* viewer.link("github:u2");
      const [mine, theirs] = service.hooks;
      expect(mine!.url).not.toBe(theirs!.url);
      expect(mine!.secret).not.toBe(theirs!.secret);
      expect((yield* deliver(mine!, opened("Faster search"))).status).toBe(204);
      expect((yield* deliver(theirs!, opened("Dark mode"))).status).toBe(204);
      expect(
        (yield* deliver(mine!, opened("Signed with the other member's secret"), theirs!.secret))
          .status,
        "one member's secret does not sign for another's address",
      ).toBe(401);
      yield* viewer.settle;
      expect(yield* seen).toEqual([
        { user_id: "u1", title: "Faster search" },
        { user_id: "u2", title: "Dark mode" },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "a wrongly signed delivery is refused before its body is parsed, and an oversized one before it is read",
  () =>
    Effect.gen(function* () {
      const { service, viewer, deliver, seen } = yield* setUp();
      yield* viewer.link("github:u1");
      const hook = service.hooks[0]!;
      expect((yield* deliver(hook, "this is not JSON", "a guessed secret")).status).toBe(401);
      expect(
        (yield* deliver(hook, "this is not JSON")).status,
        "signed, then parsed by handle",
      ).toBe(500);
      const path = new URL(hook.url).pathname;
      const huge = yield* viewer.fetch(path, {
        init: {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(2 * 1024 * 1024),
          },
          body: "{}",
        },
      });
      expect(huge.status).toBe(413);
      const unknown = yield* viewer.fetch("/webhooks/github/0123456789abcdef0123456789abcdef", {
        init: { method: "POST", headers: { "content-length": "2" }, body: "{}" },
      });
      expect(unknown.status).toBe(404);
      yield* viewer.settle;
      expect(yield* seen).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("unlinking removes the hook at GitHub, and its address answers nothing after", () =>
  Effect.gen(function* () {
    const { service, viewer, deliver } = yield* setUp();
    yield* viewer.link("github:u1");
    yield* viewer.link("github:u2");
    yield* viewer.unlink("github:u1");
    expect(service.hooks.map((hook) => [hook.token, hook.deleted])).toEqual([
      ["gh-u1", true],
      ["gh-u2", false],
    ]);
    expect((yield* deliver(service.hooks[0]!, opened("After unlinking"))).status).toBe(404);
    expect((yield* deliver(service.hooks[1]!, opened("Still linked"))).status).toBe(204);
  }).pipe(Effect.scoped),
);

it.effect(
  "a delivery for a link that has ended is refused, even before its unlink hook has run, and the member's new link gets its own",
  () =>
    Effect.gen(function* () {
      const { service, viewer, deliver, seen } = yield* setUp({
        "github:u1#acc-first": "gh-u1",
        "github:u1#acc-second": "gh-u1",
      });
      yield* viewer.link("github:u1#acc-first");
      const first = service.hooks[0]!;
      expect((yield* deliver(first, opened("Before the replacement"))).status).toBe(204);
      yield* viewer.endLink("github:u1#acc-first");
      yield* viewer.link("github:u1#acc-second");
      const second = service.hooks[1]!;
      expect(
        (yield* deliver(first, opened("To the ended link"))).status,
        "the ended link's address takes nothing, though its unlink hook has not run",
      ).toBe(410);
      expect((yield* deliver(second, opened("To the new link"))).status).toBe(204);
      yield* viewer.unlink("github:u1#acc-first");
      expect(first.deleted, "the ended link's hook still unregisters it").toBe(true);
      yield* viewer.settle;
      expect(yield* seen).toEqual([
        { user_id: "u1", title: "Before the replacement" },
        { user_id: "u1", title: "To the new link" },
      ]);
    }).pipe(Effect.scoped),
);
