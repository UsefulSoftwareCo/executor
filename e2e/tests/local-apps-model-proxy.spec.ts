import { expect, layer } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Clock, Deferred, Effect, Exit, Fiber, Layer, Redacted, Schema, Stream } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { createServer, request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { rawStream } from "../support/raw-stream.ts";
import { expectHeldThrough, expectRedeployMidStream } from "../support/proxy-checks.ts";
import { emulatorRequest } from "../support/emulators.ts";
import {
  fiveMinutes,
  holdThrough,
  manyMessages,
  realtimeEndpoint,
} from "../support/realtime-hold.ts";

const appDirectory = "packages/apps-next/test-apps/model-proxy";
const proxyKey = "proxy-key-for-the-scenario";
const keys = { openai_1: "sk-limited", openai_2: "sk-second", openai_3: "sk-third" };
const chunks = 30;
const everyMs = 200;
const acrossRedeploy = { prompt: "across a redeploy", chunks: 120, everyMs: 1_000 };

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });

interface Use {
  readonly key: string;
  readonly status: number;
  readonly bytes: number;
  readonly firstByteAt: number | null;
  readonly endedAt: number | null;
}

const OpenAiRequest = Schema.Struct({
  model: Schema.NonEmptyString,
  messages: Schema.NonEmptyArray(Schema.Struct({ role: Schema.String, content: Schema.String })),
});

const upstream = Effect.gen(function* () {
  const used: Array<{ -readonly [K in keyof Use]: Use[K] }> = [];
  const completions = HttpRouter.add(
    "POST",
    "/v1/chat/completions",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const key = (request.headers["authorization"] ?? "").replace(/^Bearer /u, "");
      const pieces: Array<Uint8Array> = [];
      yield* Stream.runForEach(request.stream, (chunk) => Effect.sync(() => pieces.push(chunk)));
      const bytes = pieces.reduce((total, piece) => total + piece.length, 0);
      const text = new TextDecoder().decode(Buffer.concat(pieces));
      const body = yield* Effect.try(() => JSON.parse(text) as unknown).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const messages = Schema.decodeUnknownOption(OpenAiRequest)(body);
      if (!Object.values(keys).includes(key)) {
        used.push({ key, status: 401, bytes, firstByteAt: null, endedAt: null });
        return HttpServerResponse.jsonUnsafe(
          {
            error: {
              message: "Incorrect API key provided.",
              type: "invalid_request_error",
              param: null,
              code: "invalid_api_key",
            },
          },
          { status: 401 },
        );
      }
      if (messages._tag === "None") {
        used.push({ key, status: 400, bytes, firstByteAt: null, endedAt: null });
        return HttpServerResponse.jsonUnsafe(
          {
            error: {
              message: "We could not parse the JSON body of your request.",
              type: "invalid_request_error",
              param: null,
              code: null,
            },
          },
          { status: 400 },
        );
      }
      const long = messages.value.messages.some(
        (message) => message.content === acrossRedeploy.prompt,
      );
      const count = long ? acrossRedeploy.chunks : chunks;
      const gapMs = long ? acrossRedeploy.everyMs : everyMs;
      const use = {
        key,
        status: 200,
        bytes,
        firstByteAt: null as number | null,
        endedAt: null as number | null,
      };
      used.push(use);
      if (key === keys.openai_1) {
        use.status = 429;
        return HttpServerResponse.jsonUnsafe(
          {
            error: { message: "Rate limit reached", type: "requests", code: "rate_limit_exceeded" },
          },
          { status: 429, headers: { "retry-after": "20" } },
        );
      }
      const encoder = new TextEncoder();
      const parts = Stream.range(0, count - 1).pipe(
        Stream.mapEffect((index) =>
          Effect.gen(function* () {
            if (index > 0) yield* Effect.sleep(`${gapMs} millis`);
            const now = yield* Clock.currentTimeMillis;
            if (use.firstByteAt === null) use.firstByteAt = now;
            if (index === count - 1) use.endedAt = now;
            return encoder.encode(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${index} ` } }], sent: index })}\n\n`,
            );
          }),
        ),
        Stream.concat(Stream.make(encoder.encode("data: [DONE]\n\n"))),
      );
      return HttpServerResponse.stream(parts, { contentType: "text/event-stream" });
    }).pipe(Effect.orDie),
  );
  const services = yield* Layer.build(
    HttpRouter.serve(completions, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
    ),
  );
  const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
  if (!("port" in server.address)) return yield* Effect.die("The upstream needs a TCP listener");
  return { origin: `http://127.0.0.1:${server.address.port}`, used };
});

interface Streamed {
  readonly status: number;
  readonly key: string | undefined;
  readonly firstByteAt: number;
  readonly endedAt: number;
  readonly sent: ReadonlyArray<number>;
  readonly done: boolean;
  readonly text: string;
}

const callProxy = (
  origin: string,
  app: string,
  path: string,
  payload: string,
  authorization: string | null,
) =>
  Effect.callback<Streamed, Error>((resume) => {
    const server = new URL(origin);
    let firstByteAt = 0;
    let text = "";
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "POST",
        headers: {
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
          "content-type": "application/json",
          accept: "application/json",
          "content-length": String(Buffer.byteLength(payload)),
          ...(authorization === null ? {} : { authorization }),
        },
      },
      (response) => {
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          if (firstByteAt === 0) firstByteAt = Date.now();
          text += chunk;
        });
        response.on("end", () => {
          const events = text.split("\n\n").filter((line) => line.startsWith("data: "));
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              key: response.headers["x-proxy-key"] as string | undefined,
              firstByteAt,
              endedAt: Date.now(),
              sent: events
                .map((line) => line.slice(6))
                .filter((data) => data !== "[DONE]")
                .map((data) => (JSON.parse(data) as { sent: number }).sent),
              done: events.some((line) => line === "data: [DONE]"),
              text,
            }),
          );
        });
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(payload);
  });

layer(TestLive, { excludeTestServices: true })("Local model proxy app", (it) => {
  it.effect(
    scenarios.localAppsModelProxy.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const model = yield* upstream;
          const echo = yield* emulatorRequest(
            "https://openai.emulators.dev",
            "/_emulate/instances",
            {
              instance: `executor-model-proxy-local-${(yield* Clock.currentTimeMillis).toString(36)}`,
            },
          ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
          const realtime = realtimeEndpoint(echo.providerBaseUrl);
          const files = (yield* readAppDirectory(appDirectory))
            .filter((file) => !file.path.startsWith("test/"))
            .map((file) =>
              file.path === "upstream.ts"
                ? { ...file, content: `export const upstream = ${JSON.stringify(model.origin)};\n` }
                : file.path === "realtime.ts"
                  ? { ...file, content: `export const realtime = ${JSON.stringify(realtime)};\n` }
                  : file,
            );
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Model proxy", files },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const saved = yield* session.send(
            "PUT",
            `/dashboard/api/apps-host/apps/${app.id}/settings/PROXY_KEY`,
            { value: proxyKey },
            headers,
          );
          expect(saved.status, JSON.stringify(saved.body)).toBe(200);
          for (const [name, value] of Object.entries(keys)) {
            const connection = yield* Effect.flatMap(
              session.send(
                "POST",
                "/v1/account-connections",
                { owner: "local", target: { app: app.id, requirement: name, scope: "app" } },
                headers,
              ),
              (response) => body(Created, response),
            );
            const linked = yield* session.send(
              "POST",
              "/v1/account-connections/submit",
              {
                connection: connection.id,
                owner: "local",
                method: "key",
                label: name,
                fields: { api_key: value },
              },
              headers,
            );
            expect(linked.status, JSON.stringify(linked.body)).toBe(200);
          }

          const ask = JSON.stringify({
            model: "gpt-5-mini",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          });
          const path = "/v1/chat/completions";
          const bearer = `Bearer ${proxyKey}`;
          const first = yield* callProxy(target.metadata.origin, app.id, path, ask, bearer);
          const second = yield* callProxy(target.metadata.origin, app.id, path, ask, bearer);
          const third = yield* callProxy(target.metadata.origin, app.id, path, ask, bearer);
          const wrong = yield* callProxy(
            target.metadata.origin,
            app.id,
            path,
            ask,
            "Bearer sk-proj-not-the-proxys-key-1234",
          );
          const missing = yield* callProxy(target.metadata.origin, app.id, path, ask, null);
          const executorKey = yield* callProxy(
            target.metadata.origin,
            app.id,
            path,
            ask,
            `Bearer ${Redacted.value(target.apiKey)}`,
          );
          const inPath = yield* callProxy(
            target.metadata.origin,
            app.id,
            `/k/${proxyKey}/v1/chat/completions`,
            ask,
            null,
          );
          const large = JSON.stringify({
            model: "gpt-5-mini",
            messages: [{ role: "user", content: "x".repeat(1024 * 1024 - 100) }],
          });
          const big = yield* callProxy(target.metadata.origin, app.id, path, large, bearer);
          yield* evidence.json("upstream.json", model.used);
          yield* evidence.json("calls.json", {
            first,
            second,
            third,
            wrong: { status: wrong.status, body: wrong.text },
            missing: { status: missing.status, body: missing.text },
            executorKey: { status: executorKey.status, body: executorKey.text },
            inPath: { status: inPath.status, body: inPath.text.slice(0, 300) },
            big: big.status,
          });

          for (const call of [first, second, third, big]) {
            expect(call.status).toBe(200);
            expect(call.done).toBe(true);
            expect(call.sent).toEqual(Array.from({ length: chunks }, (_, index) => index));
          }
          expect(wrong.status).toBe(401);
          expect(JSON.parse(wrong.text)).toEqual({
            error: {
              message:
                "Incorrect API key provided: sk-proj-*******************1234. Ask whoever runs this proxy for its key.",
              type: "invalid_request_error",
              code: "invalid_api_key",
              param: null,
            },
            status: 401,
          });
          expect(missing.status).toBe(401);
          expect(JSON.parse(missing.text)).toEqual({
            error: {
              message:
                "You didn't provide an API key. You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY).",
              type: "invalid_request_error",
              param: null,
              code: null,
            },
          });
          expect(executorKey.status).toBe(401);
          expect(JSON.parse(executorKey.text)).toMatchObject({ error: { code: null } });
          expect(inPath.status).toBe(403);
          expect(JSON.parse(inPath.text)).toEqual({ _tag: "UiForbidden" });
          expect([first.key, second.key, third.key]).toEqual(["openai_2", "openai_2", "openai_3"]);
          expect(model.used.slice(0, 4).map((use) => [use.key, use.status])).toEqual([
            [keys.openai_1, 429],
            [keys.openai_2, 200],
            [keys.openai_2, 200],
            [keys.openai_3, 200],
          ]);
          const served = model.used[1]!;
          expect(first.firstByteAt).toBeLessThan(served.endedAt ?? 0);
          expect(model.used.at(-1)?.bytes).toBe(Buffer.byteLength(large));

          const server = new URL(target.metadata.origin);
          const firstChunk = yield* Deferred.make<void>();
          const inFlight = yield* Effect.forkChild(
            rawStream(
              `${server.origin}${path}`,
              JSON.stringify({
                model: "gpt-5-mini",
                stream: true,
                messages: [{ role: "user", content: acrossRedeploy.prompt }],
              }),
              {
                host: `${app.id.replace(/^app_/u, "app-")}.localhost:${server.port}`,
                authorization: bearer,
              },
              () => Deferred.doneUnsafe(firstChunk, Exit.void),
            ),
          );
          yield* Deferred.await(firstChunk).pipe(Effect.timeout("60 seconds"));
          const redeployStartedAt = yield* Clock.currentTimeMillis;
          const redeployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: app.id, files },
            headers,
          );
          const redeployAnsweredAt = yield* Clock.currentTimeMillis;
          const across = yield* Fiber.join(inFlight);
          yield* evidence.json("redeploy-mid-stream.json", {
            redeployStatus: redeployed.status,
            across,
            redeployStartedAfterStreamMs: redeployStartedAt - across.startedAt,
            redeployAnsweredAfterStreamMs: redeployAnsweredAt - across.startedAt,
            streamEndedAfterRedeployStartedMs: across.endedAt - redeployStartedAt,
          });
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          expect(across.status).toBe(200);
          expectRedeployMidStream(
            across,
            { chunks: acrossRedeploy.chunks, intervalMs: acrossRedeploy.everyMs },
            acrossRedeploy.chunks,
            redeployStartedAt,
            "aborted",
          );

          const holdHeaders = {
            host: `${app.id.replace(/^app_/u, "app-")}.localhost:${server.port}`,
          };
          const held = yield* holdThrough(
            `${server.origin}/v1/realtime-hold`,
            proxyKey,
            fiveMinutes,
            holdHeaders,
          );
          const many = yield* holdThrough(
            `${server.origin}/v1/realtime-hold`,
            proxyKey,
            manyMessages,
            holdHeaders,
          );
          yield* evidence.json("websocket-hold.json", { realtime, held, many });
          expectHeldThrough(held, fiveMinutes);
          expectHeldThrough(many, manyMessages);
        }),
      ),
    { timeout: 900_000 },
  );
});
