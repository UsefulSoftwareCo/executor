import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const recordsPaths = [
  "records/calls",
  "records/calls?outcome=failed",
  "records/health",
  "records/traces/0123456789abcdef0123456789abcdef",
  "records/query",
  "runs",
  "runs/workflow:Digest:x",
];

layer(TestLive, { excludeTestServices: true })("Local records with the platform off", (it) => {
  it.effect(scenarios.localAppsRecordsOff.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const saved = yield* session.send(
          "POST",
          "/v1/apps",
          {
            owner: "local",
            name: `Records off ${randomUUID().slice(0, 8)}`,
            files: todaysFormatPing("records-off"),
          },
          headers,
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const id = (saved.body as { readonly id: string }).id;
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${id}?owner=local`, undefined, headers)
            .pipe(Effect.ignore),
        );
        const unknown = yield* session.send(
          "GET",
          `/api/apps/${id}/no-such-route`,
          undefined,
          headers,
        );
        const answers: Record<string, unknown> = { unknown };
        for (const path of recordsPaths) {
          const answer = yield* session.send(
            path === "records/query" ? "POST" : "GET",
            `/api/apps/${id}/${path}`,
            path === "records/query" ? { sql: "SELECT 1" } : undefined,
            headers,
          );
          answers[path] = answer;
          expect(
            [answer.status, answer.body],
            `${path}: with the platform off it is not mounted, so it answers as a path that never existed`,
          ).toEqual([unknown.status, unknown.body]);
        }
        const document = yield* session.send("GET", "/openapi.json", undefined, headers);
        expect(document.status).toBe(200);
        const paths = Object.keys(
          (document.body as { readonly paths?: Record<string, unknown> }).paths ?? {},
        );
        answers["openapi paths"] = paths;
        yield* evidence.json("records-off.json", answers);
        expect(
          paths.filter((path) => /^\/api\/apps\/\{[^}]+\}\/(records|runs)(\/|$)/u.test(path)),
          "the management document lists no app records or app runs path",
        ).toEqual([]);
      }),
    ),
  );
});
