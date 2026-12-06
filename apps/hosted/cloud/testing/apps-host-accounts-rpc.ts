import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, FiberSet, Layer } from "effect";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import {
  appsHostAccountsRpc,
  CloudAppsCapabilities,
} from "../src/infrastructure/cloud-apps-capabilities.ts";

const secret = "a".repeat(64);
let built = 0;
let answered = 0;

const product = Layer.effectDiscard(Effect.sync(() => void built++)).pipe(
  Layer.merge(
    Layer.succeed(
      CloudAppsCapabilities,
      Effect.succeed(() =>
        Effect.sync(() => {
          answered++;
          return new Response("settings", { status: 200 });
        }),
      ),
    ),
  ),
);

let backgroundRan = 0;

const recording = Layer.effect(
  CloudAppsCapabilities,
  Effect.map(
    makeExecutionMemo(
      Effect.gen(function* () {
        const fibers = yield* FiberSet.make();
        yield* Effect.addFinalizer(() => FiberSet.awaitEmpty(fibers));
        return (work: Effect.Effect<void>) => FiberSet.run(fibers, work);
      }),
    ),
    (background) =>
      Effect.succeed(() =>
        Effect.gen(function* () {
          const run = yield* background;
          yield* run(Effect.sync(() => void backgroundRan++));
          return new Response("recorded", { status: 200 });
        }),
      ),
  ),
);

const record = Effect.gen(function* () {
  const { appsHostAccounts } = appsHostAccountsRpc(recording, yield* Layer.makeMemoMap);
  const before = backgroundRan;
  const response = yield* appsHostAccounts(
    secret,
    new Request("https://control.internal/apps/app_b/app-events/record", { method: "POST" }),
  ).pipe(
    Effect.provideService(Cloudflare.WorkerEnvironment, {
      APPS_HOST_AUTH: secret,
    } as unknown as Cloudflare.WorkerEnvironment["Service"]),
  );
  return {
    status: response.status,
    body: yield* Effect.promise(() => response.text()),
    background: backgroundRan > before,
  };
});

const call = (given: string) =>
  Effect.gen(function* () {
    const { appsHostAccounts } = appsHostAccountsRpc(product, yield* Layer.makeMemoMap);
    const before = { built, answered };
    const response = yield* appsHostAccounts(
      given,
      new Request("https://control.internal/apps/app_b/settings/read", { method: "POST" }),
    ).pipe(
      Effect.provideService(Cloudflare.WorkerEnvironment, {
        APPS_HOST_AUTH: secret,
      } as unknown as Cloudflare.WorkerEnvironment["Service"]),
    );
    return {
      status: response.status,
      body: yield* Effect.promise(() => response.text()),
      builtProduct: built > before.built,
      answered: answered > before.answered,
    };
  });

const results = await Effect.runPromise(
  Effect.all({
    missing: call(""),
    wrong: call("b".repeat(64)),
    prefix: call(secret.slice(0, 32)),
    right: call(secret),
    recordStartingBackgroundWork: record,
  }),
);
console.log(JSON.stringify(results));
