import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Ref,
  Schedule,
  Schema,
  Scope,
} from "effect";
import { HttpClient, HttpRouter, HttpServer } from "effect/http";
import { freshConnectionHttpClient } from "./fresh-connections.ts";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";
import { NetAddress } from "effect/net";
import { trackedClient } from "./clients.ts";
import { makeControlledClock } from "./controlled-clock.ts";
import { requireSession } from "./session.ts";

const Api = HttpApi.make("lab-clock").add(
  HttpApiGroup.make("jobs")
    .add(
      HttpApiEndpoint.get("budget", "/budget", {
        success: Schema.Struct({ at: Schema.Number }),
      }),
    )
    .add(HttpApiEndpoint.get("ticks", "/ticks", { success: Schema.Number }))
    .add(
      HttpApiEndpoint.get("leave", "/leave/:kind", {
        params: { kind: Schema.Literals(["saves", "saves-then-waits", "never-answers"]) },
        success: Schema.String,
      }),
    ),
);

const realIo = Effect.promise(() => readFile(import.meta.filename));

export const clockProbeServer = Effect.fnUntraced(function* (
  limits?: Parameters<typeof makeControlledClock>[1],
) {
  const session = requireSession();
  const clock = yield* makeControlledClock(session.t0, limits);
  const saved = yield* Ref.make(0);
  const mayFinish = yield* Deferred.make<void>();
  const betweenWaits = yield* Deferred.make<void>();
  const mayWaitAgain = yield* Deferred.make<void>();
  const server = yield* Effect.scope;
  const ticks = yield* Ref.make(0);
  const handlers = HttpApiBuilder.group(Api, "jobs", (handle) =>
    handle
      .handle("budget", () =>
        realIo.pipe(
          Effect.andThen(Effect.never.pipe(Effect.timeout("2 seconds"), Effect.ignore)),
          Effect.andThen(Clock.currentTimeMillis),
          Effect.map((at) => ({ at })),
        ),
      )
      .handle("ticks", () => Ref.get(ticks))
      .handle("leave", ({ params }) =>
        Deferred.await(mayFinish).pipe(
          Effect.andThen(Ref.update(saved, (count) => count + 1)),
          Effect.raceFirst(Effect.forever(Effect.sleep("1 second"))),
          Effect.andThen(
            params.kind === "saves-then-waits"
              ? Deferred.succeed(betweenWaits, undefined).pipe(
                  Effect.andThen(Deferred.await(mayWaitAgain)),
                  Effect.andThen(Effect.sleep("3 seconds")),
                )
              : Effect.void,
          ),
          Effect.forkIn(server),
          Effect.andThen(
            params.kind === "never-answers" ? Effect.never : Effect.succeed("answered"),
          ),
        ),
      ),
  );
  const background = Layer.effectDiscard(
    Effect.forkScoped(
      Effect.repeat(
        realIo.pipe(Effect.andThen(Ref.update(ticks, (count) => count + 1))),
        Schedule.spaced("1 minute"),
      ),
    ),
  );
  const app = HttpRouter.serve(
    HttpApiBuilder.layer(Api).pipe(Layer.provide(handlers), Layer.provide(background)),
    { disableLogger: true, disableListenLog: true },
  ).pipe(
    Layer.provideMerge(
      NodeHttpServer.layer(() => createServer(), {
        host: "127.0.0.1",
        port: 0,
        disablePreemptiveShutdown: true,
      }),
    ),
  );
  const scope = yield* Effect.acquireRelease(Scope.make(), (opened) =>
    Scope.close(opened, Exit.void),
  );
  const context = yield* Layer.buildWithScope(app, scope).pipe(
    Effect.provideService(Clock.Clock, clock.clock),
  );
  const address = Context.get(context, HttpServer.HttpServer).address;
  const port = NetAddress.isInetAddressV4(address) ? address.port : 0;
  const fetchClient = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
  const client = yield* HttpApiClient.make(Api, { baseUrl: `http://127.0.0.1:${port}` }).pipe(
    Effect.provideService(HttpClient.HttpClient, trackedClient(clock, fetchClient)),
  );
  const close = clock.release.pipe(
    Effect.exit,
    Effect.tap(() => Scope.close(scope, Exit.void)),
  );
  const closeDuring = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const closed = yield* Effect.forkChild(close, { startImmediately: true });
      yield* work;
      return yield* Fiber.join(closed);
    });
  return {
    clock,
    client,
    close,
    closeDuring,
    finishSaves: Deferred.succeed(mayFinish, undefined),
    betweenWaits: Deferred.await(betweenWaits),
    waitAgain: Deferred.succeed(mayWaitAgain, undefined),
    saved: Ref.get(saved),
    t0: session.t0,
  };
});
