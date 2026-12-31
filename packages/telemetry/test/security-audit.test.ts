import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Duration, Effect, Layer, Logger, Schema, type Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { makeAppTelemetryForwarder } from "../src/app-forwarder.ts";
import { IsolateTelemetryConfig, isolateTelemetry } from "../src/isolate.ts";
import { securityAuditMessage } from "../src/security-audit.ts";
import { CurrentTelemetryClient } from "../src/transport.ts";
import declarations from "./security-audit.verifies.ts";

const collector = "https://collector.example";
const securityLog = "https://security.example/v1/logs";

interface Exported {
  readonly body: string | undefined;
  readonly attributes: Readonly<Record<string, unknown>>;
}
interface LogsBody {
  readonly resourceLogs?: ReadonlyArray<{
    readonly scopeLogs: ReadonlyArray<{
      readonly logRecords: ReadonlyArray<{
        readonly body: { readonly stringValue?: string };
        readonly attributes: ReadonlyArray<{ readonly key: string; readonly value: object }>;
      }>;
    }>;
  }>;
}

const records = (bytes: Uint8Array): ReadonlyArray<Exported> =>
  ((JSON.parse(new TextDecoder().decode(bytes)) as LogsBody).resourceLogs ?? []).flatMap(
    ({ scopeLogs }) =>
      scopeLogs.flatMap(({ logRecords }) =>
        logRecords.map(({ body, attributes }) => ({
          body: body.stringValue,
          attributes: Object.fromEntries(
            attributes.map(({ key, value }) => [key, Object.values(value)[0]]),
          ),
        })),
      ),
  );

type SecurityLog = "answers" | "refuses" | "refuses some" | "never answers";

const isolate = (securityLogDoes: () => SecurityLog) =>
  Effect.gen(function* () {
    const general: Array<Exported> = [];
    const security: Array<Exported> = [];
    const tokens = new Set<string>();
    const client = HttpClient.make((request) =>
      Effect.suspend(() => {
        if (request.body._tag !== "Uint8Array") throw new Error("Expected an encoded batch");
        const answer = Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}")));
        if (request.url !== securityLog) {
          general.push(...records(request.body.body));
          return answer;
        }
        tokens.add(request.headers["authorization"] ?? "none");
        const does = securityLogDoes();
        if (does === "never answers") return Effect.never;
        if (does === "refuses")
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(null, { status: 403 })),
          );
        if (does === "refuses some")
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({ partialSuccess: { rejectedLogRecords: "1" } }),
            ),
          );
        security.push(...records(request.body.body));
        return answer;
      }),
    );
    const telemetry = yield* isolateTelemetry(
      yield* Schema.decodeUnknownEffect(IsolateTelemetryConfig)({
        service: "executor-cloud",
        version: "test",
        environment: "test",
        logs: { url: `${collector}/v1/logs`, headers: { authorization: "Bearer general" } },
        audit: { url: securityLog, headers: { authorization: "Bearer security" } },
      }),
      () => {},
      Logger.make(() => {}),
    ).pipe(Effect.provide(Layer.succeed(CurrentTelemetryClient, client)));
    return {
      general,
      security,
      tokens,
      request: <A, E>(work: Effect.Effect<A, E, Scope.Scope>) =>
        Effect.scoped(work).pipe(Effect.provide(telemetry)),
    };
  });

const kept = {
  "audit.action": "account.link",
  "audit.outcome": "success",
  "audit.target.id": "acc_1",
  "audit.app": "app_1",
  "executor.user.id": "user_1",
  "executor.organization.id": "org_1",
  "client.address": "203.0.113.7",
};
const leftOut = {
  "url.path": "/org/acme/apps",
  "executor.organization.slug": "acme",
  "tool.unlisted": "left out",
  "audit.unlisted": "left out",
};
const audit = Effect.logInfo(securityAuditMessage).pipe(
  Effect.annotateLogs({ ...kept, ...leftOut }),
);
const Line = Schema.Literals(["audit", "audited", "security.audit.later", "worked"]);
const lines = Arbitrary.array(Arbitrary.schema(Line), { minLength: 1, maxLength: 8 });
const write = (written: ReadonlyArray<typeof Line.Type>) =>
  Effect.forEach(written, (line) => (line === "audit" ? audit : Effect.logInfo(line)), {
    discard: true,
  });
const appLogs = {
  traces: [],
  logs: [
    JSON.stringify({
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: "1000",
                  body: { stringValue: securityAuditMessage },
                  attributes: [{ key: "audit.action", value: { stringValue: "user.delete" } }],
                },
              ],
            },
          ],
        },
      ],
    }),
  ],
  dropped: 0,
};
const audits = (written: ReadonlyArray<typeof Line.Type>) =>
  written.filter((line) => line === "audit").length;

tests(declarations, {
  "copies-only-named-fields": property({ lines }, ({ lines }) =>
    Effect.gen(function* () {
      const { general, security, tokens, request } = yield* isolate(() => "answers");
      yield* request(
        Effect.gen(function* () {
          yield* write(lines);
          const forward = yield* makeAppTelemetryForwarder;
          yield* forward(appLogs, "a".repeat(32), {});
        }),
      );
      expect(security).toEqual(
        Array.from({ length: audits(lines) }, () => ({
          body: securityAuditMessage,
          attributes: kept,
        })),
      );
      expect([...tokens]).toEqual(audits(lines) === 0 ? [] : ["Bearer security"]);
      const own = general.filter(({ attributes }) => "effect.fiberId" in attributes);
      expect(own.map(({ body }) => body)).toEqual(
        lines.map((line) => (line === "audit" ? securityAuditMessage : line)),
      );
      for (const { body, attributes } of own)
        if (body === securityAuditMessage) expect(attributes).toMatchObject(leftOut);
    }),
  ),
  "outage-stays-its-own": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [outage, reported] of [
          [
            "refuses",
            { "executor.telemetry.failure": "transport", "executor.telemetry.http_status": 403 },
          ],
          ["refuses some", { "executor.telemetry.failure": "partial-success" }],
          ["never answers", undefined],
        ] as const) {
          let does: SecurityLog = outage;
          const { general, security, request } = yield* isolate(() => does);
          const [waited, answer] = yield* Effect.timed(
            request(Effect.as(write(["audit", "worked"]), "answered")),
          );
          expect(answer).toBe("answered");
          expect(Duration.toSeconds(waited), outage).toBeLessThan(3);
          expect(general.map(({ body }) => body)).toEqual([securityAuditMessage, "worked"]);
          expect(security).toEqual([]);
          if (reported === undefined) continue;
          does = "answers";
          yield* request(write(["audit"]));
          expect(security).toHaveLength(1);
          expect(
            general.filter(({ body }) => body === "Telemetry export failed"),
            outage,
          ).toMatchObject([
            {
              attributes: {
                "executor.telemetry.signal": "audit",
                "executor.telemetry.rejected_records": 1,
                ...reported,
              },
            },
          ]);
        }
      }),
    { runs: 1 },
  ),
});
