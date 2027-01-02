import * as Cloudflare from "alchemy/Cloudflare";
import { RuntimeContext } from "alchemy";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { servedRequest } from "./served-request.ts";

export type AppsHostAccountsAnswer = (request: Request) => Effect.Effect<Response | undefined>;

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

const lateRemoval = /\/removal\/late$/u;

const unreported = <A, E, R>(
  handler: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | Scope.Scope> => handler;

const refused = (status: number) => new Response(null, { status });

export const appsHostAccountsRpc = <ROut, E, RIn>(
  product: Layer.Layer<ROut, E, RIn>,
  memoMap: Layer.MemoMap,
  reportErrors: <A, E, R>(handler: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | Scope.Scope>,
) => ({
  appsHostAccounts: (secret: string, request: Request) =>
    Effect.gen(function* () {
      const environment = yield* Cloudflare.WorkerEnvironment;
      if (!sameSecret(secret, environment.APPS_HOST_AUTH)) return refused(401);
      const call = yield* Scope.make();
      const reported = lateRemoval.test(new URL(request.url).pathname) ? reportErrors : unreported;
      const answered = yield* Effect.gen(function* () {
        const capabilities = yield* CloudAppsCapabilities;
        if (capabilities === undefined) return refused(404);
        const answer = yield* capabilities;
        const answered = yield* answer(request);
        return answered ?? refused(404);
      }).pipe(
        servedRequest,
        Effect.provide(product),
        Effect.provideService(Layer.CurrentMemoMap, memoMap),
        reported,
        Scope.provide(call),
        Effect.orElseSucceed(() => refused(503)),
      );
      const execution = yield* Effect.serviceOption(Cloudflare.WorkerExecutionContext);
      const closed = Scope.close(call, Exit.void);
      if (execution._tag === "Some")
        yield* execution.value.waitUntil(closed).pipe(Effect.provide(RuntimeContext.phantom));
      else yield* closed;
      return answered;
    }),
});
