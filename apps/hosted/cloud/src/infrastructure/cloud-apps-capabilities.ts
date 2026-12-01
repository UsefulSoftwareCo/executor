import * as Cloudflare from "alchemy/Cloudflare";
import { Context, Effect, Layer } from "effect";

export type AppsHostAccountsAnswer = (request: Request) => Promise<Response | undefined>;

export const CloudAppsCapabilities = Context.Reference<
  Effect.Effect<AppsHostAccountsAnswer> | undefined
>("executor/cloud/CloudAppsCapabilities", { defaultValue: () => undefined });

export const sameSecret = (given: unknown, expected: unknown) => {
  if (typeof given !== "string" || typeof expected !== "string" || expected.length === 0)
    return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++)
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return difference === 0;
};

const refused = (status: number) => new Response(null, { status });

export const appsHostAccountsRpc = <ROut, E, RIn>(
  product: Layer.Layer<ROut, E, RIn>,
  memoMap: Layer.MemoMap,
) => ({
  appsHostAccounts: (secret: string, request: Request) =>
    Effect.gen(function* () {
      const environment = yield* Cloudflare.WorkerEnvironment;
      if (!sameSecret(secret, environment.APPS_HOST_AUTH)) return refused(401);
      return yield* Effect.gen(function* () {
        const capabilities = yield* CloudAppsCapabilities;
        if (capabilities === undefined) return refused(404);
        const answer = yield* capabilities;
        const answered = yield* Effect.promise(() => answer(request));
        return answered ?? refused(404);
      }).pipe(
        Effect.provide(product),
        Effect.provideService(Layer.CurrentMemoMap, memoMap),
        Effect.orElseSucceed(() => refused(503)),
      );
    }),
});
