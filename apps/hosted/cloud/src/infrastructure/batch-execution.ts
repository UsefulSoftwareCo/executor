import { dashboardBatchPath } from "@executor-js/dashboard-start/batch";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { Context, Effect, Scope } from "effect";
import { HttpRouter, type HttpServerResponse } from "effect/http";

const BatchScope = Context.Reference<Scope.Scope | undefined>("executor/cloud/BatchScope", {
  defaultValue: () => undefined,
});

export const dashboardBatchRoute = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.route(
    "POST",
    dashboardBatchPath,
    Effect.gen(function* () {
      const scope = yield* Scope.fork(yield* Effect.scope, "sequential");
      return yield* Effect.provideService(handler, BatchScope, scope);
    }),
  );

export const makeBatchExecutionMemo = <A, E, R>(build: Effect.Effect<A, E, R | Scope.Scope>) =>
  Effect.map(makeExecutionMemo(build), (memo) =>
    Effect.flatMap(BatchScope, (scope) =>
      scope === undefined ? memo : Scope.provide(memo, scope),
    ),
  );
