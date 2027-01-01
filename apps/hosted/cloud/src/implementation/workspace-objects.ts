import { SourceError, admitSource, BlobStoreError, type AppCodeId } from "@executor-js/sdk/core";
import { RuntimeContext } from "alchemy";
import type * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Option } from "effect";
import { providerFailureCode } from "./provider-failure.ts";
import { readR2Object } from "./r2-read.ts";
import type { WorkspaceObjects } from "./workspace-cache.ts";

type Bucket = Pick<Effect.Success<ReturnType<typeof Cloudflare.R2.ReadWriteBucket>>, "get" | "put">;

export const workspaceObjects = (bucket: Bucket): WorkspaceObjects => {
  const key = (code: AppCodeId) => `app-source/${code}/workspace.json`;
  const observe =
    (operation: "get" | "put") =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.annotateCurrentSpan({ "storage.blob.failure.code": providerFailureCode(error) }),
        ),
        Effect.mapError(() => new BlobStoreError({ operation })),
      );
  return {
    get: (code, largest = Number.POSITIVE_INFINITY) =>
      Effect.gen(function* () {
        const object = yield* bucket.get(key(code));
        if (object === null) return Option.none();
        if (object.size > largest) {
          yield* Effect.ignore(Effect.tryPromise(async () => object.readable?.cancel()));
          return Option.none();
        }
        if (largest === Number.POSITIVE_INFINITY)
          yield* admitSource(object.size).pipe(
            Effect.onError(() =>
              Effect.ignore(Effect.tryPromise(async () => object.readable?.cancel())),
            ),
          );
        return Option.some({ etag: object.etag, body: yield* object.json<unknown>() });
      }).pipe(
        readR2Object,
        Effect.provide(RuntimeContext.phantom),
        Effect.catch((error): Effect.Effect<never, BlobStoreError | SourceError> =>
          error instanceof SourceError
            ? Effect.fail(error)
            : Effect.fail(error).pipe(observe("get")),
        ),
      ),
    put: (code, body) =>
      bucket.put(key(code), body).pipe(
        Effect.flatMap((object) =>
          object === null
            ? Effect.fail(new BlobStoreError({ operation: "put" }))
            : Effect.succeed(object.etag),
        ),
        Effect.provide(RuntimeContext.phantom),
        observe("put"),
      ),
    replace: (code, body, etag) =>
      bucket.put(key(code), body, { onlyIf: { etagMatches: etag } }).pipe(
        Effect.map((object) => object !== null),
        Effect.provide(RuntimeContext.phantom),
        observe("put"),
      ),
  };
};
