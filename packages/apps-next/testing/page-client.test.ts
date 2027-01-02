/** The requests a page's client sends. */
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { afterEach, expect, it, vi } from "vitest";
import { pageHttpClient, PageOrigin } from "../src/page/http.ts";

const origin = "https://app.example.com";
afterEach(() => vi.unstubAllGlobals());

it("sends the read the document preloads without headers, so Firefox reuses the answer", async () => {
  const link = { href: `${origin}/api/tasks?done=no` };
  vi.stubGlobal("document", Object.assign(new EventTarget(), { querySelectorAll: () => [link] }));
  const sent: Array<Request> = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    sent.push(new Request(input, init));
    return Promise.resolve(Response.json([]));
  };
  const read = (url: string) => HttpClient.get(url).pipe(Effect.withSpan("page"));
  await Effect.gen(function* () {
    yield* read("/api/tasks?done=no");
    yield* read("/api/tasks?done=no");
    yield* read("/api/people");
  }).pipe(
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provide(pageHttpClient),
    Effect.provideService(PageOrigin, origin),
    Effect.runPromise,
  );
  expect(sent.map((request) => request.headers.has("traceparent"))).toEqual([false, true, true]);
  expect([...(sent[0]?.headers.keys() ?? [])]).toEqual([]);
});
