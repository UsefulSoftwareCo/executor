import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Clock, Context, Effect, Exit, Layer, Ref, Schedule, Schema, Scope } from "effect";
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
    .add(HttpApiEndpoint.get("ticks", "/ticks", { success: Schema.Number })),
);

const realIo = Effect.promise(() => readFile(import.meta.filename));

export const clockProbeServer = Effect.gen(function* () {
  const session = requireSession();
  const clock = yield* makeControlledClock(session.t0);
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
      .handle("ticks", () => Ref.get(ticks)),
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
    Layer.provideMerge(NodeHttpServer.layer(() => createServer(), { host: "127.0.0.1", port: 0 })),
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
  return { clock, client, close, t0: session.t0 };
});
