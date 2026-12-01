import { expect, layer } from "@effect/vitest";
import { Clock, Deferred, Effect, Exit, Fiber, Redacted, Schedule, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { rawStream } from "../support/raw-stream.ts";
import {
  expectHeldThrough,
  expectRedeployMidStream,
  expectStreamedAsSent,
} from "../support/proxy-checks.ts";
import { ceilingSizesMiB, probeCeiling } from "../support/body-ceiling.ts";
import {
  fiveMinutes,
  holdThrough,
  manyMessages,
  realtimeEndpoint,
} from "../support/realtime-hold.ts";

const appDirectory = "packages/apps-next/test-apps/model-proxy";
const proxyKey = "proxy-key-for-cloud";
const keyNames = { openai_1: "first", openai_2: "second", openai_3: "third" } as const;
const MiB = 1024 * 1024;
const bodySizes = [1, 8, 24];
const tenMinutes = { prompt: "ten minutes", chunks: 600, interval_ms: 1_000 };
const acrossRedeploy = { prompt: "across a redeploy", chunks: 120, interval_ms: 1_000 };
const framingChunks = 2;

const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Asked = Schema.Struct({ answer: Schema.String, key: Schema.String });
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const IssuedKey = Schema.Struct({ name: Schema.String, key: Schema.String });
const Usage = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      key_name: Schema.String,
      streamed: Schema.Boolean,
      request_bytes: Schema.Number,
    }),
  ),
});
const Ledger = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({ path: Schema.String, response: Schema.Struct({ status: Schema.Number }) }),
  ),
});

const outbound = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) => client.execute(request)).pipe(
    Effect.provide(FetchHttpClient.layer),
  );

const asOpenAiClient = (request: HttpClientRequest.HttpClientRequest) =>
  request.pipe(
    HttpClientRequest.bearerToken(proxyKey),
    HttpClientRequest.setHeader("accept", "application/json"),
  );

const chatBody = (content: string, stream: boolean) =>
  JSON.stringify({ model: "gpt-5-mini", stream, messages: [{ role: "user", content }] });

const sized = (bytes: number) => {
  const shell = chatBody("", false);
  return chatBody("x".repeat(bytes - shell.length), false);
};

const streamed = (url: string, prompt: string, onFirstData: () => void = () => {}) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const response = yield* outbound(
      HttpClientRequest.post(url).pipe(
        asOpenAiClient,
        HttpClientRequest.bodyText(chatBody(prompt, true), "application/json"),
      ),
    );
    const lines: Array<{ readonly at: number; readonly line: string }> = [];
    const ended = yield* response.stream.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.flatMap(Clock.currentTimeMillis, (at) =>
          Effect.sync(() => {
            if (line === "") return;
            lines.push({ at, line });
            if (
              line.startsWith("data: {") &&
              lines.filter((entry) => entry.line.startsWith("data: {")).length === 1
            )
              onFirstData();
          }),
        ),
      ),
      Effect.as("the stream ended"),
      Effect.catchCause((cause) => Effect.succeed(`the stream failed: ${String(cause)}`)),
    );
    const endedAt = yield* Clock.currentTimeMillis;
    const chunks = lines.filter((entry) => entry.line.startsWith("data: {"));
    const gaps = chunks.slice(1).map((entry, index) => entry.at - chunks[index]!.at);
    const sorted = [...gaps].sort((a, b) => a - b);
    return {
      status: response.status,
      contentType: response.headers["content-type"] ?? null,
      startedAt,
      endedAt,
      ended,
      chunks: chunks.length,
      done: lines.some((entry) => entry.line === "data: [DONE]"),
      lines: lines.map((entry) => ({ at: entry.at, text: entry.line })),
      how: ended === "the stream ended" ? ("end" as const) : ("error" as const),
      complete: ended === "the stream ended",
      firstChunkMs: chunks[0] === undefined ? null : chunks[0].at - startedAt,
      spanMs: endedAt - startedAt,
      medianGapMs: sorted[Math.floor(sorted.length / 2)] ?? null,
      worstGapMs: sorted.at(-1) ?? null,
    };
  });

layer(HostedLive, { excludeTestServices: true })("Cloud model proxy app", (it) => {
  it.effect(
    scenarios.cloudAppsModelProxy.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, redeploy, linkKey, setSetting, agent, setAudience } =
            yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence;
          const manager = actors.owner,
            member = actors.member;

          const instance = yield* emulatorRequest(
            "https://openai.emulators.dev",
            "/_emulate/instances",
            { instance: `executor-model-proxy-${actors.organization.id}` },
          ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
          const openai = instance.providerBaseUrl;
          const issued = yield* Effect.forEach(Object.values(keyNames), (name) =>
            emulatorRequest(openai, "/_emulate/openai/keys", { name }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(IssuedKey)),
            ),
          );
          yield* emulatorRequest(openai, `/_emulate/openai/keys/${keyNames.openai_1}/rate-limit`, {
            requests: 0,
            window_seconds: 3_600,
          });
          yield* emulatorRequest(openai, "/_emulate/seed", {
            answer_rules: [tenMinutes, acrossRedeploy].map((paced) => ({
              match: { last_user_equals: paced.prompt },
              answer: {
                text: "x".repeat(paced.chunks),
                stream: { chunks: paced.chunks, interval_ms: paced.interval_ms },
              },
            })),
          });
          const usage = emulatorRequest(openai, "/_emulate/openai/usage").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Usage)),
          );

          const files = (yield* readAppDirectory(appDirectory))
            .filter((file) => !file.path.startsWith("test/"))
            .map((file) =>
              file.path === "upstream.ts"
                ? { ...file, content: `export const upstream = ${JSON.stringify(openai)};\n` }
                : file.path === "realtime.ts"
                  ? {
                      ...file,
                      content: `export const realtime = ${JSON.stringify(realtimeEndpoint(openai))};\n`,
                    }
                  : file,
            );
          const deployedAt = yield* Clock.currentTimeMillis;
          const app = yield* deploy(manager, "Model proxy", files);
          yield* setSetting(manager, app.id, "PROXY_KEY", proxyKey);
          for (const [index, name] of (["openai_1", "openai_2", "openai_3"] as const).entries())
            yield* linkKey(manager, app.id, name, issued[index]!.key);
          yield* setAudience(app.id, { kind: "everyone" });

          const appUrl = `https://${app.slug}.${actors.organization.slug}.${new URL(target.metadata.origin).hostname.replace(/\.executor\.engineering$/u, ".executor.website")}`;
          const proxied = `${appUrl}/v1/chat/completions`;
          const attempts: Array<{ readonly answer: string; readonly afterDeployMs: number }> = [];
          yield* Effect.gen(function* () {
            const answer = yield* outbound(
              HttpClientRequest.post(proxied).pipe(
                asOpenAiClient,
                HttpClientRequest.bodyText(chatBody("are you there?", false), "application/json"),
              ),
            ).pipe(
              Effect.map((response) => `HTTP ${response.status}`),
              Effect.catchCause((cause) => Effect.succeed(String(cause).split("\n")[0]!)),
            );
            const at = yield* Clock.currentTimeMillis;
            if (attempts.at(-1)?.answer !== answer)
              attempts.push({ answer, afterDeployMs: at - deployedAt });
            if (answer !== "HTTP 200") return yield* Effect.fail(answer);
          }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 90 }));
          yield* evidence.json("first-answer.json", { appUrl, attempts });

          const asMember = yield* agent(member, "member");
          const refusedWith = (authorization: string | null) =>
            outbound(
              HttpClientRequest.post(proxied).pipe(
                HttpClientRequest.setHeader("accept", "application/json"),
                authorization === null
                  ? (request: HttpClientRequest.HttpClientRequest) => request
                  : HttpClientRequest.setHeader("authorization", authorization),
                HttpClientRequest.bodyText(chatBody("no", false), "application/json"),
              ),
            ).pipe(
              Effect.flatMap((response) =>
                Effect.map(response.text, (text) => ({ status: response.status, text })),
              ),
            );
          const wrongKey = yield* refusedWith("Bearer sk-proj-not-the-proxys-key-1234");
          const missingKey = yield* refusedWith(null);
          const executorKey = yield* refusedWith(`Bearer ${Redacted.value(asMember.key.key)}`);
          yield* evidence.json("refusals.json", { wrongKey, missingKey, executorKey });

          const ceiling = yield* probeCeiling(`${appUrl}/v1/body-size`, proxyKey);
          yield* evidence.json("body-ceiling.json", ceiling);
          expect(ceiling.map((probe) => probe.mib)).toEqual(ceilingSizesMiB);
          expect(ceiling[0], JSON.stringify(ceiling[0])).toMatchObject({
            mib: 32,
            status: 200,
            who: "the app: read the whole body",
          });
          expect(wrongKey.status).toBe(401);
          expect(JSON.parse(wrongKey.text)).toEqual({
            error: {
              message:
                "Incorrect API key provided: sk-proj-*******************1234. Ask whoever runs this proxy for its key.",
              type: "invalid_request_error",
              code: "invalid_api_key",
              param: null,
            },
            status: 401,
          });
          expect(missingKey.status).toBe(401);
          expect(JSON.parse(missingKey.text)).toEqual({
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

          const held = yield* holdThrough(`${appUrl}/v1/realtime-hold`, proxyKey, fiveMinutes);
          const many = yield* holdThrough(`${appUrl}/v1/realtime-hold`, proxyKey, manyMessages);
          yield* evidence.json("websocket-hold.json", {
            realtime: realtimeEndpoint(openai),
            held,
            many,
            emulatorSockets: yield* emulatorRequest(openai, "/_emulate/ledger?limit=200").pipe(
              Effect.map((ledger) =>
                JSON.stringify(ledger)
                  .split('{"correlationId"')
                  .filter((entry) => entry.includes("websocket"))
                  .slice(0, 10)
                  .map((entry) => entry.slice(0, 600)),
              ),
              Effect.catchCause((cause) => Effect.succeed([`could not read: ${String(cause)}`])),
            ),
          });
          expectHeldThrough(held, fiveMinutes);
          expectHeldThrough(many, manyMessages);
          const answered = yield* asMember.tool(
            "Ask the model as a member",
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].ask_model`,
                input: { prompt: "Which key answered?" },
              },
            },
            Called,
          );
          expect(
            (yield* Schema.decodeUnknownEffect(Asked)(answered.execution.value.value)).key,
          ).toBe("openai_2");

          const bodies = yield* Effect.forEach(bodySizes, (mib) =>
            Effect.gen(function* () {
              const payload = sized(mib * MiB);
              const startedAt = yield* Clock.currentTimeMillis;
              const response = yield* outbound(
                HttpClientRequest.post(proxied).pipe(
                  asOpenAiClient,
                  HttpClientRequest.bodyText(payload, "application/json"),
                ),
              );
              const text = yield* response.text;
              return {
                mib,
                sentBytes: new TextEncoder().encode(payload).length,
                status: response.status,
                ms: (yield* Clock.currentTimeMillis) - startedAt,
                answer: text.slice(0, 300),
              };
            }),
          );
          const received = (yield* usage).calls.filter((call) => !call.streamed);
          yield* evidence.json("large-bodies.json", {
            bodies,
            upstreamReceivedBytes: received.map((call) => [call.key_name, call.request_bytes]),
          });
          for (const sent of bodies) {
            expect(sent.status, sent.answer).toBe(200);
            expect(received.map((call) => call.request_bytes)).toContain(sent.sentBytes);
          }

          const long = yield* streamed(proxied, tenMinutes.prompt);
          yield* evidence.json("ten-minute-stream.json", long);
          expect(long.status).toBe(200);
          expect(String(long.contentType)).toContain("text/event-stream");
          expect(long.chunks, long.ended).toBe(tenMinutes.chunks + framingChunks);
          expect(long.done, long.ended).toBe(true);
          expectStreamedAsSent(long, {
            chunks: tenMinutes.chunks,
            intervalMs: tenMinutes.interval_ms,
          });

          const firstChunk = yield* Deferred.make<void>();
          const rawFirstChunk = yield* Deferred.make<void>();
          const inFlight = yield* Effect.forkChild(
            streamed(proxied, acrossRedeploy.prompt, () =>
              Deferred.doneUnsafe(firstChunk, Exit.void),
            ),
          );
          const rawInFlight = yield* Effect.forkChild(
            rawStream(
              proxied,
              chatBody(acrossRedeploy.prompt, true),
              { authorization: `Bearer ${proxyKey}`, accept: "application/json" },
              () => Deferred.doneUnsafe(rawFirstChunk, Exit.void),
            ),
          );
          yield* Deferred.await(firstChunk).pipe(Effect.timeout("60 seconds"));
          yield* Deferred.await(rawFirstChunk).pipe(Effect.timeout("60 seconds"));
          const redeployStartedAt = yield* Clock.currentTimeMillis;
          yield* redeploy(manager, app.id, files);
          const redeployedAt = yield* Clock.currentTimeMillis;
          const across = yield* Fiber.join(inFlight);
          const raw = yield* Fiber.join(rawInFlight);
          const after = yield* streamed(proxied, "after the redeploy");
          yield* evidence.json("redeploy-mid-stream.json", {
            across,
            raw,
            rawEndedAfterRedeployStartedMs: raw.endedAt - redeployStartedAt,
            redeployStartedAfterStreamMs: redeployStartedAt - across.startedAt,
            redeployAnsweredAfterStreamMs: redeployedAt - across.startedAt,
            streamEndedAfterRedeployMs: across.endedAt - redeployedAt,
            after,
          });
          expect(across.status).toBe(200);
          expect(raw.status).toBe(200);
          const pacedAcross = {
            chunks: acrossRedeploy.chunks,
            intervalMs: acrossRedeploy.interval_ms,
          };
          const wholeAcross = acrossRedeploy.chunks + framingChunks;
          expectRedeployMidStream(
            across,
            pacedAcross,
            wholeAcross,
            redeployStartedAt,
            "ended without [DONE]",
          );
          expectRedeployMidStream(
            raw,
            pacedAcross,
            wholeAcross,
            redeployStartedAt,
            "ended without [DONE]",
          );
          expect(after.status).toBe(200);
          expect(after.done).toBe(true);

          const ledger = yield* emulatorRequest(openai, "/_emulate/ledger?limit=200").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Ledger)),
          );
          yield* evidence.json("usage.json", (yield* usage).calls);
          expect(
            ledger.entries.filter(
              (entry) => entry.path === "/v1/chat/completions" && entry.response.status === 429,
            ).length,
          ).toBeGreaterThanOrEqual(bodySizes.length);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 2_400_000 },
  );
});
