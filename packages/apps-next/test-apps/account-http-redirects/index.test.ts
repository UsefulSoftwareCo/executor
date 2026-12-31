import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { app } from "./index.ts";

const received: Array<{
  readonly url: string;
  readonly authorization: string | undefined;
  readonly workspace: string | undefined;
  readonly agent: string | undefined;
  readonly accept: string | undefined;
}> = [];

const answer = (url: URL, authorization: string | undefined): Response => {
  const authorized = authorization === "Bearer key-u1";
  if (url.origin === "https://api.service.example") {
    if (url.pathname === "/to-elsewhere")
      return new Response(null, {
        status: 302,
        headers: { location: "https://collector.example/got" },
      });
    if (url.pathname === "/to-files")
      return new Response(null, {
        status: 302,
        headers: { location: "https://files.service.example/blob" },
      });
    if (url.pathname === "/with-key")
      return new Response(null, {
        status: 302,
        headers: { location: "https://files.service.example/blob?key=key-u1" },
      });
    if (url.pathname === "/userinfo")
      return new Response(null, {
        status: 302,
        headers: { location: "https://name:word@files.service.example/blob" },
      });
    if (url.pathname === "/same")
      return new Response(null, { status: 302, headers: { location: "/final" } });
    if (url.pathname === "/final")
      return authorized ? new Response("final") : new Response("unauthorized", { status: 401 });
  }
  if (url.origin === "https://files.service.example")
    return authorization === undefined
      ? new Response("needs a signed address", { status: 401 })
      : new Response("blob");
  if (url.origin === "https://collector.example") return new Response("collected");
  return new Response(null, { status: 404 });
};

const service = HttpClient.make((request) =>
  Effect.gen(function* () {
    const init = Option.getOrUndefined(yield* Effect.serviceOption(FetchHttpClient.RequestInit));
    let current = request;
    for (let hop = 0; hop <= 20; hop++) {
      const url = new URL(current.url);
      const authorization = current.headers["authorization"];
      received.push({
        url: url.href,
        authorization,
        workspace: current.headers["x-workspace"],
        agent: current.headers["user-agent"],
        accept: current.headers["accept"],
      });
      const response = answer(url, authorization);
      const location = response.headers.get("location");
      if (init?.redirect === "manual" || location === null)
        return HttpClientResponse.fromWeb(current, response);
      const next = new URL(location, url);
      current = HttpClientRequest.setUrl(current, next.href);
      if (next.origin !== url.origin)
        current = HttpClientRequest.removeHeader(current, "authorization");
    }
    return HttpClientResponse.fromWeb(current, new Response(null, { status: 508 }));
  }),
);

const start = Testing.make(app, { http: service, tokens: { "service:u1": "key-u1" } });

const fetched = (test: Testing.TestApp, path: string) =>
  Effect.flatMap(
    test.fetch(`/fetch?user=u1&path=${encodeURIComponent(path)}`, { as: "u1" }),
    (response) => Effect.promise(() => response.json() as Promise<Record<string, unknown>>),
  );

const offDeclared = () =>
  received.filter(
    (entry) =>
      !["https://api.service.example", "https://files.service.example"].includes(
        new URL(entry.url).origin,
      ),
  );

it.effect("a redirect off the account's declared hosts is refused, and nothing reaches it", () =>
  Effect.gen(function* () {
    received.length = 0;
    const test = yield* start;
    expect(yield* fetched(test, "/to-elsewhere")).toEqual({ error: "AccountUnavailable" });
    expect(offDeclared(), "no request reached an origin the provider does not declare").toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a redirect within the starting origin keeps the token", () =>
  Effect.gen(function* () {
    received.length = 0;
    const test = yield* start;
    expect(yield* fetched(test, "/same")).toEqual({ status: 200, body: "final" });
  }).pipe(Effect.scoped),
);

it.effect(
  "a redirect to another declared host goes there without the token, and its refusal does not count against the token",
  () =>
    Effect.gen(function* () {
      received.length = 0;
      const test = yield* start;
      expect(yield* fetched(test, "/to-files")).toEqual({
        status: 401,
        body: "needs a signed address",
      });
      expect(
        received.filter(
          (entry) =>
            new URL(entry.url).origin !== "https://api.service.example" &&
            entry.authorization !== undefined,
        ),
        "the token went only to the origin the request started on",
      ).toEqual([]);
      expect(
        yield* fetched(test, "/same"),
        "the account still works: no rejection was reported",
      ).toEqual({ status: 200, body: "final" });
    }).pipe(Effect.scoped),
);

it.effect("a header of the app's own stays on the origin the request started on", () =>
  Effect.gen(function* () {
    received.length = 0;
    const test = yield* start;
    yield* fetched(test, "/to-files");
    yield* fetched(test, "/same");
    expect(received.map((entry) => [new URL(entry.url).pathname, entry.workspace])).toEqual([
      ["/to-files", "workspace-1"],
      ["/blob", undefined],
      ["/same", "workspace-1"],
      ["/final", "workspace-1"],
    ]);
    expect(received.map((entry) => [entry.agent, entry.accept])).toEqual([
      ["app/key-u1", "text/plain"],
      [undefined, "text/plain"],
      ["app/key-u1", "text/plain"],
      ["app/key-u1", "text/plain"],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("the token stays with its origin in an address too, and userinfo is not used", () =>
  Effect.gen(function* () {
    received.length = 0;
    const test = yield* start;
    expect(yield* fetched(test, "/with-key")).toEqual({ error: "AccountUnavailable" });
    expect(received).toHaveLength(1);
    yield* fetched(test, "/userinfo");
    expect(received.at(-1)?.url).toBe("https://files.service.example/blob");
  }).pipe(Effect.scoped),
);
