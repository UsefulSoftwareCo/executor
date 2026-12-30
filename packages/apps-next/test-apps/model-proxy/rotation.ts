import { Clock, Effect, Option, Schema, Stream } from "effect";
import { HttpClientRequest, type HttpClientResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { accounts, keyNames } from "./accounts.ts";

export class AllLimited extends Schema.TaggedError<AllLimited>()("AllLimited", {
  retryAfterSeconds: Schema.Finite,
  message: Schema.String,
}) {}

const turnKey = "rotation/next";

const order = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const next = Number((yield* store.get(turnKey)) ?? "0") % keyNames.length;
  yield* store.set(turnKey, String((next + 1) % keyNames.length));
  return [...keyNames.slice(next), ...keyNames.slice(0, next)];
});

const resetSeconds = (response: HttpClientResponse.HttpClientResponse, now: number) => {
  const retryAfter = Number(response.headers["retry-after"]);
  if (Number.isFinite(retryAfter)) return retryAfter;
  const reset = Number(
    response.headers["x-ratelimit-reset-requests"] ?? response.headers["x-rate-limit-reset"],
  );
  return Number.isFinite(reset)
    ? Math.max(1, reset > 1e9 ? Math.ceil(reset - now / 1000) : reset)
    : 60;
};

export const send = <E>(
  path: string,
  init: {
    readonly contentType: string;
    readonly size: number;
    readonly body: Stream.Stream<Uint8Array, E>;
    readonly accept: string | undefined;
  },
  base: string,
) =>
  Effect.gen(function* () {
    let soonest = Option.none<number>();
    for (const name of yield* order) {
      const account = yield* accounts.app[name];
      const request = HttpClientRequest.post(`${base}${path}`).pipe(
        HttpClientRequest.bodyStream(init.body as Stream.Stream<Uint8Array, never>, {
          contentType: init.contentType,
          contentLength: init.size,
        }),
        init.accept === undefined
          ? (same) => same
          : HttpClientRequest.setHeader("accept", init.accept),
      );
      const response = yield* account.http
        .execute(request)
        .pipe(Effect.catchTag("NotLinked", () => Effect.succeed(undefined)));
      if (response === undefined) continue;
      if (response.status !== 429) return { response, key: name };
      const wait = resetSeconds(response, yield* Clock.currentTimeMillis);
      soonest = Option.some(
        Option.match(soonest, { onNone: () => wait, onSome: (s) => Math.min(s, wait) }),
      );
      yield* response.text.pipe(Effect.ignore);
    }
    return yield* new AllLimited({
      retryAfterSeconds: Option.getOrElse(soonest, () => 60),
      message: "Every linked key is rate limited (or none is linked).",
    });
  });
