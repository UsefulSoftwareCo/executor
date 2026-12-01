import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "../index.ts";

const proxyKey = "proxy-key-for-tests";
const keys = { openai_1: "sk-one", openai_2: "sk-two", openai_3: "sk-three" };

interface Used {
  readonly key: string;
  readonly status: number;
  readonly bytes: number;
}

const fakeUpstream = (options: {
  readonly limited: ReadonlyArray<string>;
  readonly chunks?: number;
}) => {
  const used: Array<Used> = [];
  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      const key = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const body = request.body;
      const chunksIn =
        body._tag === "Uint8Array"
          ? [body.body]
          : body._tag === "Stream"
            ? yield* Stream.runCollect(body.stream).pipe(Effect.orDie)
            : [];
      const bytes = chunksIn.reduce((total, chunk) => total + chunk.length, 0);
      const head = new TextDecoder().decode(chunksIn[0]?.slice(0, 200) ?? new Uint8Array());
      const streamed = head.includes('"stream":true');
      const status = options.limited.includes(key) ? 429 : 200;
      used.push({ key, status, bytes });
      if (status === 429)
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            {
              error: {
                message: "Rate limit reached",
                type: "requests",
                code: "rate_limit_exceeded",
              },
            },
            { status: 429, headers: { "retry-after": "7" } },
          ),
        );
      if (!streamed)
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ choices: [{ message: { content: `answered with ${key}` } }] }),
        );
      const chunks = options.chunks ?? 3;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let index = 0; index < chunks; index++)
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `part ${index} ` } }] })}\n\n`,
              ),
            );
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return HttpClientResponse.fromWeb(
        request,
        new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }),
      );
    }),
  );
  return { client, used };
};

const completion = (body: unknown, headers: Record<string, string> = {}) => ({
  init: {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  },
});

const request = { model: "gpt-5-mini", stream: true, messages: [{ role: "user", content: "hi" }] };

const setup = (limited: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const upstream = fakeUpstream({ limited });
    const proxy = yield* Testing.make(app, {
      http: upstream.client,
      tokens: keys,
      settings: { PROXY_KEY: proxyKey },
    });
    return { proxy, upstream };
  });

it.effect(
  "a caller with the proxy's key in Authorization gets the upstream's stream through, as from OpenAI, and a key in the path is not a way in",
  () =>
    Effect.gen(function* () {
      const { proxy, upstream } = yield* setup([]);
      const byHeader = yield* proxy.fetch(
        "/v1/chat/completions",
        completion(request, { authorization: `Bearer ${proxyKey}` }),
      );
      expect(byHeader.status).toBe(200);
      expect(byHeader.headers.get("content-type")).toBe("text/event-stream");
      const text = yield* Effect.promise(() => byHeader.text());
      expect(text).toContain("part 0 ");
      expect(text.trim().endsWith("data: [DONE]")).toBe(true);
      const byPath = yield* proxy.fetch(`/k/${proxyKey}/v1/chat/completions`, completion(request));
      expect(byPath.status).toBe(401);
      expect(upstream.used.map((use) => use.status)).toEqual([200]);
    }).pipe(Effect.scoped),
);

it.effect("no key, or another key, is refused before the upstream is asked", () =>
  Effect.gen(function* () {
    const { proxy, upstream } = yield* setup([]);
    const none = yield* proxy.fetch("/v1/chat/completions", completion(request));
    const wrong = yield* proxy.fetch(
      "/v1/chat/completions",
      completion(request, { authorization: "Bearer sk-not-ours" }),
    );
    expect([none.status, wrong.status]).toEqual([401, 401]);
    expect(yield* Effect.promise(() => none.json())).toEqual({
      error: {
        message:
          "You didn't provide an API key. You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY).",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    });
    expect(yield* Effect.promise(() => wrong.json())).toEqual({
      error: {
        message:
          "Incorrect API key provided: sk-not-ours. Ask whoever runs this proxy for its key.",
        type: "invalid_request_error",
        code: "invalid_api_key",
        param: null,
      },
      status: 401,
    });
    const long = yield* proxy.fetch(
      "/v1/chat/completions",
      completion(request, { authorization: "Bearer sk-proj-not-a-real-key-1234" }),
    );
    expect(
      ((yield* Effect.promise(() => long.json())) as { error: { message: string } }).error.message,
    ).toBe(
      "Incorrect API key provided: sk-proj-***************1234. Ask whoever runs this proxy for its key.",
    );
    expect(upstream.used).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a 429 from one key moves the request to the next, and calls rotate across keys", () =>
  Effect.gen(function* () {
    const { proxy, upstream } = yield* setup([keys.openai_1]);
    const statuses: Array<[number, string | null]> = [];
    for (let call = 0; call < 3; call++) {
      const response = yield* proxy.fetch(
        "/v1/chat/completions",
        completion(request, { authorization: `Bearer ${proxyKey}` }),
      );
      yield* Effect.promise(() => response.text());
      statuses.push([response.status, response.headers.get("x-proxy-key")]);
    }
    expect(statuses).toEqual([
      [200, "openai_2"],
      [200, "openai_2"],
      [200, "openai_3"],
    ]);
    expect(upstream.used.map((use) => [use.key, use.status])).toEqual([
      [keys.openai_1, 429],
      [keys.openai_2, 200],
      [keys.openai_2, 200],
      [keys.openai_3, 200],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("when every key is limited the caller gets a 429 with the soonest retry", () =>
  Effect.gen(function* () {
    const { proxy, upstream } = yield* setup(Object.values(keys));
    const response = yield* proxy.fetch(
      "/v1/chat/completions",
      completion(request, { authorization: `Bearer ${proxyKey}` }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(upstream.used.map((use) => use.status)).toEqual([429, 429, 429]);
  }).pipe(Effect.scoped),
);

it.effect("an 8 MiB request body reaches the upstream whole, and again after a 429", () =>
  Effect.gen(function* () {
    const { proxy, upstream } = yield* setup([keys.openai_1]);
    const big = { ...request, messages: [{ role: "user", content: "x".repeat(8 * 1024 * 1024) }] };
    const size = new TextEncoder().encode(JSON.stringify(big)).length;
    const response = yield* proxy.fetch(
      "/v1/chat/completions",
      completion(big, { authorization: `Bearer ${proxyKey}` }),
    );
    yield* Effect.promise(() => response.text());
    expect(response.status).toBe(200);
    expect(response.headers.get("x-proxy-request-bytes")).toBe(String(size));
    expect(upstream.used.map((use) => [use.status, use.bytes])).toEqual([
      [429, size],
      [200, size],
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a signed-in member uses the proxy from Executor with no key; nobody signed in is refused",
  () =>
    Effect.gen(function* () {
      const { proxy, upstream } = yield* setup([]);
      const member = yield* proxy.fetch("/chat", { as: "u1", ...completion(request) });
      expect(member.status).toBe(200);
      expect(yield* Effect.promise(() => member.text())).toContain("data: [DONE]");
      const nobody = yield* proxy.fetch("/chat", completion(request));
      expect(nobody.status).toBe(401);
      expect(upstream.used.map((use) => use.status)).toEqual([200]);
    }).pipe(Effect.scoped),
);

it.effect("an agent's ask_model goes through the next key when one is limited", () =>
  Effect.gen(function* () {
    const { proxy, upstream } = yield* setup([keys.openai_1]);
    const asked = yield* proxy.callTool("ask_model", { prompt: "hello" }, { as: "u1" });
    expect(asked.structured).toEqual({ answer: `answered with ${keys.openai_2}`, key: "openai_2" });
    expect(upstream.used.map((use) => [use.key, use.status])).toEqual([
      [keys.openai_1, 429],
      [keys.openai_2, 200],
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "the body-size route reads a body to its end and answers its byte count and FNV-1a hash, without asking the upstream",
  () =>
    Effect.gen(function* () {
      const { proxy, upstream } = yield* setup([]);
      const body = new Uint8Array(3 * 1024 * 1024).map((_, index) => (index * 7) % 251);
      let hash = 2166136261;
      for (const byte of body) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
      const answer = yield* proxy.fetch("/v1/body-size", {
        init: {
          method: "POST",
          body,
          headers: {
            authorization: `Bearer ${proxyKey}`,
            "content-type": "application/octet-stream",
          },
        },
      });
      expect(answer.status).toBe(200);
      expect(yield* Effect.promise(() => answer.json())).toEqual({
        bytes: body.length,
        fnv1a: hash.toString(16).padStart(8, "0"),
      });
      const refused = yield* proxy.fetch("/v1/body-size", {
        init: { method: "POST", body: "x", headers: { authorization: "Bearer sk-not-ours" } },
      });
      expect(refused.status).toBe(401);
      expect(upstream.used).toEqual([]);
    }).pipe(Effect.scoped),
);
