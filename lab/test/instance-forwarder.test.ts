import { expect } from "@effect/vitest";
import { freshConnectionFetch, property, tests } from "@executor-js/lab";
import { Effect, Exit, Ref, Schema, Scope } from "effect";
import { forwarder } from "../src/implementation/forwarder.ts";
import { startOneRequestServer } from "../src/implementation/one-request-server.ts";
import { currentSession } from "../src/implementation/session.ts";
import declarations from "./instance-forwarder.verifies.ts";

const outsideLoopback = "0.0.0.0";

const answer = (url: string) =>
  Effect.promise(() =>
    freshConnectionFetch(url).then(
      (response) => response.text(),
      () => "refused",
    ),
  );

tests(declarations, {
  "admitted-while-it-accepts": property(
    { late: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })) },
    ({ late }) =>
      Effect.gen(function* () {
        const guard = currentSession()?.egress;
        if (guard === undefined) return yield* Effect.die("the lab session has no egress guard");
        const latePaths = Array.from({ length: late }, (_, index) => `/late-${index}`);
        const paths = ["/during", ...latePaths, "/after"];
        const instance = yield* startOneRequestServer(
          Object.fromEntries(paths.map((path) => [path, { type: "text/plain", body: path }])),
        );
        const journey = yield* Scope.make();
        const own = yield* Scope.fork(journey, "sequential");
        const origin = yield* forwarder({
          listen: "loopback-v4",
          admit: (to) => guard.instanceSocket(to.host, to.port),
        }).pipe(Scope.provide(own));
        yield* Scope.addFinalizer(journey, Scope.close(own, Exit.void));
        const lateAnswers = yield* Ref.make<ReadonlyArray<string>>([]);
        yield* Scope.addFinalizer(
          journey,
          Effect.forEach(latePaths, (path) =>
            answer(`http://127.0.0.1:${origin.port}${path}`).pipe(
              Effect.flatMap((text) => Ref.update(lateAnswers, (all) => [...all, text])),
            ),
          ),
        );
        yield* origin
          .target({ host: outsideLoopback, port: Number(new URL(instance.url).port) })
          .pipe(Scope.provide(journey));
        expect(yield* answer(`http://127.0.0.1:${origin.port}/during`)).toBe("/during");
        yield* Scope.close(journey, Exit.void);
        expect(yield* Ref.get(lateAnswers)).toEqual(latePaths);
        expect(yield* answer(`http://127.0.0.1:${origin.port}/after`)).toBe("refused");
        expect(guard.take().map((violation) => violation.target)).toEqual([]);
        expect((yield* instance.exchanges).map((exchange) => exchange.path)).toEqual([
          "/during",
          ...latePaths,
        ]);
      }),
    { runs: 3 },
  ),
});
