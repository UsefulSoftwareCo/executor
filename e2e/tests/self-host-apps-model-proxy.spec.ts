import { expect, layer } from "@effect/vitest";
import { Clock, Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { rawStream } from "../support/raw-stream.ts";
import { expectHeldThrough, expectStreamedAsSent } from "../support/proxy-checks.ts";
import { ceilingSizesMiB, probeCeiling } from "../support/body-ceiling.ts";
import {
  fiveMinutes,
  holdThrough,
  manyMessages,
  realtimeEndpoint,
} from "../support/realtime-hold.ts";

const appDirectory = "packages/apps-next/test-apps/model-proxy";
const proxyKey = "proxy-key-for-self-host";
const keyNames = { openai_1: "first", openai_2: "second", openai_3: "third" } as const;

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
  calls: Schema.Array(Schema.Struct({ key_name: Schema.String, streamed: Schema.Boolean })),
});
const Received = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      key_name: Schema.String,
      streamed: Schema.Boolean,
      request_bytes: Schema.Number,
    }),
  ),
});
const MiB = 1024 * 1024;
const bodySizes = [1, 8, 24];
const tenMinutes = { prompt: "ten minutes", chunks: 600, interval_ms: 1_000 };
const framingChunks = 2;
const chatBody = (content: string, stream: boolean) =>
  JSON.stringify({ model: "gpt-5-mini", stream, messages: [{ role: "user", content }] });
const sized = (bytes: number) => {
  const shell = chatBody("", false);
  return chatBody("x".repeat(bytes - shell.length), false);
};
const Ledger = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({ path: Schema.String, response: Schema.Struct({ status: Schema.Number }) }),
  ),
});

layer(HostedLive, { excludeTestServices: true })("Self-host model proxy app", (it) => {
  it.effect(
    scenarios.selfHostAppsModelProxy.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, linkKey, setSetting, appHost, agent, setAudience, groupOf } =
            yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence;
          const manager = actors.owner,
            member = actors.member,
            outsider = actors.admin;

          const instance = yield* emulatorRequest(
            "https://openai.emulators.dev",
            "/_emulate/instances",
            {
              instance: `executor-model-proxy-${actors.organization.id}`,
            },
          ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
          const openai = instance.providerBaseUrl;
          const issued = yield* Effect.forEach(Object.values(keyNames), (name) =>
            emulatorRequest(openai, "/_emulate/openai/keys", { name }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(IssuedKey)),
            ),
          );
          yield* emulatorRequest(openai, `/_emulate/openai/keys/${keyNames.openai_1}/rate-limit`, {
            requests: 0,
            window_seconds: 600,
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
          const app = yield* deploy(manager, "Model proxy", files);
          yield* setSetting(manager, app.id, "PROXY_KEY", proxyKey);

          const byMember = yield* api.request(
            member,
            "POST",
            `/dashboard/api/apps-host/apps/${app.id}/accounts/openai_1/connections`,
          );
          expect(byMember.status, JSON.stringify(byMember.body)).toBe(403);
          for (const [index, name] of (["openai_1", "openai_2", "openai_3"] as const).entries())
            yield* linkKey(manager, app.id, name, issued[index]!.key);

          const group = yield* groupOf(member, `Model users ${app.slug}`);
          yield* setAudience(app.id, { kind: "groups", groups: [group] });

          const path = `tools[${JSON.stringify(app.slug)}].ask_model`;
          const asMember = yield* agent(member, "member");
          const answered = yield* asMember.tool(
            "Ask the model as a member in the audience",
            "call",
            { calls: { path, input: { prompt: "Which key answered?" } } },
            Called,
          );
          const asked = yield* Schema.decodeUnknownEffect(Asked)(answered.execution.value.value);
          expect(asked.key).toBe("openai_2");

          const callsBefore = (yield* usage).calls.length;
          const asOutsider = yield* agent(outsider, "outsider");
          const refused = yield* asOutsider.raw("Ask the model from outside the audience", "call", {
            calls: { path, input: { prompt: "Am I allowed?" } },
          });
          expect(Schema.is(Called)(refused.structuredContent)).toBe(false);
          expect((yield* usage).calls).toHaveLength(callsBefore);

          const host = yield* appHost(app);
          const proxied = (authorization: string | null, stream: boolean, content: string) =>
            appAddress(
              target.metadata.origin,
              host,
              "/v1/chat/completions",
              {
                "content-type": "application/json",
                accept: "application/json",
                ...(authorization === null ? {} : { authorization }),
              },
              {
                method: "POST",
                body: JSON.stringify({
                  model: "gpt-5-mini",
                  stream,
                  messages: [{ role: "user", content }],
                }),
              },
            );
          const streamed = yield* proxied(`Bearer ${proxyKey}`, true, "stream");
          expect(streamed.status).toBe(200);
          expect(String(streamed.headers["content-type"])).toContain("text/event-stream");
          expect(streamed.text.trim().endsWith("data: [DONE]")).toBe(true);
          const wrongKey = yield* proxied("Bearer sk-proj-not-the-proxys-key-1234", false, "no");
          const missingKey = yield* proxied(null, false, "no");
          const executorKey = yield* proxied(
            `Bearer ${Redacted.value(asMember.key.key)}`,
            false,
            "an Executor key by mistake",
          );
          yield* evidence.json("refusals.json", {
            wrong: { status: wrongKey.status, body: wrongKey.text },
            missing: { status: missingKey.status, body: missingKey.text },
            executorKey: { status: executorKey.status, body: executorKey.text },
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

          const ceiling = yield* probeCeiling(
            `${new URL(target.metadata.origin).origin}/v1/body-size`,
            proxyKey,
            { host },
          );
          yield* evidence.json("body-ceiling.json", ceiling);
          expect(ceiling.map((probe) => probe.mib)).toEqual(ceilingSizesMiB);
          expect(ceiling[0], JSON.stringify(ceiling[0])).toMatchObject({
            mib: 32,
            status: 200,
            who: "the app: read the whole body",
          });

          const held = yield* holdThrough(
            `${new URL(target.metadata.origin).origin}/v1/realtime-hold`,
            proxyKey,
            fiveMinutes,
            { host },
          );
          const many = yield* holdThrough(
            `${new URL(target.metadata.origin).origin}/v1/realtime-hold`,
            proxyKey,
            manyMessages,
            { host },
          );
          yield* evidence.json("websocket-hold.json", {
            realtime: realtimeEndpoint(openai),
            held,
            many,
          });
          expectHeldThrough(held, fiveMinutes);
          expectHeldThrough(many, manyMessages);

          const calls = (yield* usage).calls;
          const ledger = yield* emulatorRequest(openai, "/_emulate/ledger?limit=200").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Ledger)),
          );
          yield* evidence.json("usage.json", calls);
          yield* evidence.json("ledger.json", ledger.entries);
          expect(calls.map((call) => [call.key_name, call.streamed])).toEqual([
            [keyNames.openai_2, false],
            [keyNames.openai_2, true],
          ]);
          expect(
            ledger.entries.filter(
              (entry) => entry.path === "/v1/chat/completions" && entry.response.status === 429,
            ).length,
          ).toBeGreaterThanOrEqual(1);

          const limitOnly = (limited: keyof typeof keyNames) =>
            Effect.forEach(
              Object.entries(keyNames),
              ([slot, name]) =>
                emulatorRequest(openai, `/_emulate/openai/keys/${name}/rate-limit`, {
                  requests: slot === limited ? 0 : 1_000,
                  window_seconds: 3_600,
                }),
              { discard: true },
            );
          const replays = [
            { mib: bodySizes[0]!, limited: "openai_2", answeredBy: "openai_3" },
            { mib: bodySizes[1]!, limited: "openai_3", answeredBy: "openai_1" },
            { mib: bodySizes[2]!, limited: "openai_1", answeredBy: "openai_2" },
          ] as const;
          const bodies = yield* Effect.forEach(replays, ({ mib, limited, answeredBy }) =>
            Effect.gen(function* () {
              yield* limitOnly(limited);
              const payload = sized(mib * MiB);
              const startedAt = yield* Clock.currentTimeMillis;
              const answer = yield* appAddress(
                target.metadata.origin,
                host,
                "/v1/chat/completions",
                {
                  "content-type": "application/json",
                  accept: "application/json",
                  authorization: `Bearer ${proxyKey}`,
                },
                { method: "POST", body: payload },
              );
              return {
                mib,
                limited,
                expectedKey: answeredBy,
                answeredBy: answer.headers["x-proxy-key"] ?? null,
                sentBytes: Buffer.byteLength(payload),
                status: answer.status,
                ms: (yield* Clock.currentTimeMillis) - startedAt,
                answer: answer.text.slice(0, 300),
              };
            }),
          );
          const received = (yield* emulatorRequest(openai, "/_emulate/openai/usage").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Received)),
          )).calls.filter((call) => !call.streamed);
          yield* evidence.json("large-bodies.json", {
            bodies,
            upstreamReceivedBytes: received.map((call) => [call.key_name, call.request_bytes]),
          });
          for (const sent of bodies) {
            expect(sent.status, sent.answer).toBe(200);
            expect(sent.answeredBy, JSON.stringify(sent)).toBe(sent.expectedKey);
            expect(received.map((call) => call.request_bytes)).toContain(sent.sentBytes);
          }

          yield* emulatorRequest(openai, "/_emulate/seed", {
            answer_rules: [
              {
                match: { last_user_equals: tenMinutes.prompt },
                answer: {
                  text: "x".repeat(tenMinutes.chunks),
                  stream: { chunks: tenMinutes.chunks, interval_ms: tenMinutes.interval_ms },
                },
              },
            ],
          });
          const long = yield* rawStream(
            `${new URL(target.metadata.origin).origin}/v1/chat/completions`,
            chatBody(tenMinutes.prompt, true),
            { host, authorization: `Bearer ${proxyKey}`, accept: "application/json" },
          );
          const chunkTimes = long.lines
            .filter((line) => line.text.startsWith("data: {"))
            .map((line) => line.at);
          const gaps = chunkTimes.slice(1).map((at, index) => at - chunkTimes[index]!);
          const sortedGaps = [...gaps].sort((a, b) => a - b);
          yield* evidence.json("ten-minute-stream.json", {
            status: long.status,
            how: long.how,
            complete: long.complete,
            chunks: long.dataLines,
            done: long.done,
            firstChunkMs: chunkTimes[0] === undefined ? null : chunkTimes[0] - long.startedAt,
            spanMs: long.endedAt - long.startedAt,
            medianGapMs: sortedGaps[Math.floor(sortedGaps.length / 2)] ?? null,
            worstGapMs: sortedGaps.at(-1) ?? null,
          });
          expect(long.status).toBe(200);
          expect(long.dataLines, JSON.stringify({ how: long.how, complete: long.complete })).toBe(
            tenMinutes.chunks + framingChunks,
          );
          expect(long.done).toBe(true);
          expect(long.complete).toBe(true);
          expectStreamedAsSent(long, {
            chunks: tenMinutes.chunks,
            intervalMs: tenMinutes.interval_ms,
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 1_800_000 },
  );
});
