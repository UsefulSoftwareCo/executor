import { HostedExecutor } from "@executor-js/hosted-server";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { Effect, Exit, Layer, Scope } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { cloudAppsHostDashboardRoute } from "../src/infrastructure/cloud-apps-accounts.ts";

const seen: Array<Scope.Scope> = [];

const services = Layer.mergeAll(
  Layer.succeed(
    HostedExecutor,
    Effect.flatMap(Effect.scope, (scope) => {
      seen.push(scope);
      return Effect.fail("observed");
    }) as unknown as HostedExecutor["Service"],
  ),
  Layer.succeed(GroupDatabase, Effect.die("unused") as unknown as GroupDatabase["Service"]),
  Layer.succeed(SessionAuthentication, {} as unknown as SessionAuthentication["Service"]),
);

const results = await Effect.runPromise(
  Effect.gen(function* () {
    const handler = yield* HttpRouter.toHttpEffect(
      cloudAppsHostDashboardRoute.pipe(Layer.provide(services)),
    );
    const request = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const response = yield* handler.pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("https://dashboard.internal/dashboard/api/apps-host/apps/app_a/settings"),
          ),
        ),
      );
      yield* Scope.close(scope, Exit.void);
      return { scope, status: response.status };
    });
    const first = yield* request;
    const second = yield* request;
    return {
      statuses: [first.status, second.status],
      executorBuiltIn: [seen[0] === first.scope, seen[1] === second.scope],
      sharedAcrossRequests: seen[0] === seen[1],
    };
  }).pipe(Effect.scoped),
);

console.log(JSON.stringify(results));
