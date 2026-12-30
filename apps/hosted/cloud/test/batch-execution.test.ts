import { expect } from "@effect/vitest";
import { BatchAnswer, dashboardBatchPath } from "@executor-js/dashboard-start/batch";
import { layerWithBatches } from "@executor-js/dashboard-start/batch-host";
import { property, tests } from "@executor-js/lab";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { Effect, Layer, Schema, Stream } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import {
  dashboardBatchRoute,
  makeBatchExecutionMemo,
} from "../src/infrastructure/batch-execution.ts";
import declarations from "./batch-execution.verifies.ts";

const Resources = Schema.Struct({ pool: Schema.Int, executor: Schema.Int, read: Schema.Int });
const api = HttpApi.make("batch").add(
  HttpApiGroup.make("dashboard").add(
    HttpApiEndpoint.get("resources", "/resources", { success: Resources }),
  ),
);
const decodeAnswer = Schema.decodeUnknownEffect(Schema.fromJsonString(BatchAnswer));
const decodeResources = Schema.decodeUnknownEffect(Schema.fromJsonString(Resources));

const reads = Array.from({ length: 8 }, (_, id) => ({
  id,
  group: "dashboard",
  endpoint: "resources",
  params: {},
  query: {},
}));

tests(declarations, {
  "resources-belong-to-one-request": property(
    {},
    () =>
      Effect.gen(function* () {
        const built = { pool: 0, executor: 0, read: 0 };
        const released: Array<string> = [];
        const acquire = (kind: keyof typeof built) =>
          Effect.acquireRelease(
            Effect.gen(function* () {
              const id = ++built[kind];
              yield* Effect.yieldNow;
              return id;
            }),
            (id) => Effect.sync(() => void released.push(`${kind}:${id}`)),
          );
        const pool = yield* makeBatchExecutionMemo(acquire("pool"));
        const executor = yield* makeBatchExecutionMemo(
          Effect.all({ pool, executor: acquire("executor") }),
        );
        const read = yield* makeExecutionMemo(acquire("read"));
        const handlers = HttpApiBuilder.group(api, "dashboard", (group) =>
          group.handle("resources", () =>
            Effect.gen(function* () {
              const resources = yield* executor;
              expect(yield* pool).toBe(resources.pool);
              return { ...resources, read: yield* read };
            }),
          ),
        );
        const serve = yield* layerWithBatches(api).pipe(
          Layer.provide(handlers),
          Layer.provide(HttpServer.layerServices),
          HttpRouter.toHttpEffect,
        );
        const handle = yield* HttpRouter.toHttpEffect(
          HttpRouter.addAll([dashboardBatchRoute(serve)]),
        );
        const batch = Effect.gen(function* () {
          const origin = "https://dashboard.example";
          const request = new Request(new URL(dashboardBatchPath, origin), {
            method: "POST",
            headers: {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            body: JSON.stringify({ reads }),
          });
          const response = yield* handle.pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(request),
            ),
          );
          expect(response.status).toBe(200);
          if (response.body._tag !== "Stream") return yield* Effect.die("Expected batch stream");
          const answers = yield* response.body.stream.pipe(
            Stream.orDie,
            Stream.decodeText,
            Stream.splitLines,
            Stream.mapEffect((line) => decodeAnswer(line)),
            Stream.runCollect,
          );
          expect(answers.map(({ id }) => id).sort((a, b) => a - b)).toEqual(
            reads.map(({ id }) => id),
          );
          const results = yield* Effect.forEach(answers, (answer) => {
            expect(answer.status).toBe(200);
            return decodeResources(answer.text);
          });
          const { pool, executor } = results[0]!;
          expect(results.map((result) => [result.pool, result.executor])).toEqual(
            reads.map(() => [pool, executor]),
          );
          expect(released).not.toContain(`pool:${pool}`);
          expect(released).not.toContain(`executor:${executor}`);
          return results;
        }).pipe(Effect.scoped);
        const [first, second] = yield* Effect.all([batch, batch], { concurrency: "unbounded" });
        expect(built).toEqual({ pool: 2, executor: 2, read: 16 });
        expect(new Set([...first, ...second].map(({ read }) => read)).size).toBe(16);
        expect(first[0]!.pool).not.toBe(second[0]!.pool);
        expect(first[0]!.executor).not.toBe(second[0]!.executor);
        expect(released).toHaveLength(20);
        for (const { pool, executor, read } of [...first, ...second]) {
          const readClosed = released.indexOf(`read:${read}`);
          const executorClosed = released.indexOf(`executor:${executor}`);
          const poolClosed = released.indexOf(`pool:${pool}`);
          expect(readClosed).toBeGreaterThanOrEqual(0);
          expect(executorClosed).toBeGreaterThan(readClosed);
          expect(poolClosed).toBeGreaterThan(executorClosed);
        }

        const ordinary = Effect.scoped(Effect.all([executor, executor]));
        const [one, again] = yield* ordinary;
        const [other] = yield* ordinary;
        expect(again).toBe(one);
        expect(other.pool).not.toBe(one.pool);
        expect(other.executor).not.toBe(one.executor);
        expect(released.slice(20)).toEqual([
          `executor:${one.executor}`,
          `pool:${one.pool}`,
          `executor:${other.executor}`,
          `pool:${other.pool}`,
        ]);
      }),
    { runs: 1 },
  ),
});
