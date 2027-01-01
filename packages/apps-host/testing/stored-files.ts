import { Clock, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultFileLimits } from "../src/contracts/limits.ts";
import { r2FileStore, type R2FilesBucketLike } from "../src/stores/r2-files.ts";

const pageSize = 1_000;

export interface StoredFiles {
  readonly put: (app: string, count: number) => void;
  readonly count: (app: string) => number;
  readonly failAfter: (deletes: number | undefined) => void;
  readonly deletesTake: (millis: number) => void;
  readonly mostNamesHeld: () => number;
  readonly startedOver: () => number;
  readonly purge: (
    app: string,
    how?: "batch" | "whole",
  ) => Effect.Effect<{ readonly ok: boolean; readonly left: boolean | undefined }>;
}

export const storedFiles = (): StoredFiles => {
  const keys = new Set<string>();
  const removable = { left: undefined as number | undefined };
  const time = { passed: 0, perDelete: 0 };
  const names = { held: 0, most: 0, startedOver: 0 };
  const soon = <A>(run: () => A) =>
    new Promise<A>((resolve, reject) =>
      setImmediate(() => {
        try {
          resolve(run());
        } catch (error) {
          reject(error);
        }
      }),
    );
  const bucket = {
    list: ({ prefix, cursor }: { readonly prefix: string; readonly cursor?: string }) =>
      soon(() => {
        const after = [...keys]
          .filter((key) => key.startsWith(prefix) && (cursor === undefined || key > cursor))
          .sort();
        const page = after.slice(0, pageSize);
        if (cursor === undefined) names.startedOver += 1;
        names.held += page.length;
        names.most = Math.max(names.most, names.held);
        const truncated = after.length > page.length;
        return {
          objects: page.map((key) => ({ key, size: 1, uploaded: new Date(0) })),
          delimitedPrefixes: [],
          truncated,
          ...(truncated ? { cursor: page[page.length - 1] as string } : {}),
        };
      }),
    delete: (deleted: string | ReadonlyArray<string>) =>
      soon(() => {
        const listed = typeof deleted === "string" ? [deleted] : deleted;
        names.held -= listed.length;
        time.passed += time.perDelete;
        if (removable.left === 0) throw new Error("the bucket did not answer");
        if (removable.left !== undefined) removable.left -= 1;
        for (const key of listed) keys.delete(key);
      }),
  } as unknown as R2FilesBucketLike;
  const store = r2FileStore(bucket, defaultFileLimits);
  return {
    put: (app, count) => {
      for (let file = 0; file < count; file++) keys.add(`${app}/mail/${file}.txt`);
    },
    count: (app) => [...keys].filter((key) => key.startsWith(`${app}/`)).length,
    failAfter: (deletes) => {
      removable.left = deletes;
      names.held = 0;
    },
    deletesTake: (millis) => {
      time.perDelete = millis;
    },
    mostNamesHeld: () => names.most,
    startedOver: () => names.startedOver,
    purge: (app, how = "batch") =>
      Effect.gen(function* () {
        const url = new URL(
          `https://control.internal/files/${app}/purge${how === "batch" ? "?batch" : ""}`,
        );
        const response = HttpServerResponse.toWeb(
          yield* store
            .handle(
              app,
              "purge",
              url,
              HttpServerRequest.fromWeb(new Request(url, { method: "POST" })),
            )
            .pipe(
              Effect.updateService(Clock.Clock, (clock) => ({
                ...clock,
                currentTimeMillisUnsafe: () => time.passed,
                currentTimeMillis: Effect.sync(() => time.passed),
              })),
            ),
        );
        const answer = (yield* Effect.promise(() => response.json())) as {
          readonly ok: boolean;
          readonly value?: { readonly left?: boolean };
        };
        return { ok: answer.ok, left: answer.value?.left };
      }).pipe(Effect.orDie),
  };
};
