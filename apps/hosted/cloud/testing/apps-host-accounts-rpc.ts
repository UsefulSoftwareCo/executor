import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer } from "effect";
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
      Effect.succeed(async () => {
        answered++;
        return new Response("settings", { status: 200 });
      }),
    ),
  ),
);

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
  }),
);
console.log(JSON.stringify(results));
