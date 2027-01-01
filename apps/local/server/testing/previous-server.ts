import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Effect, Layer, type Scope } from "effect";
import {
  composeLocalServer,
  listenLocal,
  localConfiguration,
  localServices,
  lockDataDirectory,
} from "../src/node.ts";

await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const settings = yield* localConfiguration(process.platform);
      const locked = yield* Deferred.make<Scope.Scope>();
      const services = yield* Layer.build(
        localServices(settings.directory, { collectorScope: Deferred.await(locked) }),
      );
      yield* Effect.gen(function* () {
        const listener = yield* listenLocal({ port: 0, password: undefined });
        yield* lockDataDirectory(settings.directory, { port: listener.port });
        yield* Deferred.succeed(locked, yield* Effect.scope);
        yield* composeLocalServer(listener, settings, { product: "cli" });
      }).pipe(Effect.provideContext(services));
      process.stdout.write("ready\n");
      return yield* Effect.never;
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
