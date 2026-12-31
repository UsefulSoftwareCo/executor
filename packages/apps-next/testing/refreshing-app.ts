import { env } from "cloudflare:workers";
import { Deferred, Duration, Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { SqlClient } from "effect/sql";
import * as CatalogStore from "../src/internal/catalog-store.ts";
import { makeEntrypoint } from "../src/runtime.ts";
import { type Gates, type RefreshKind, refreshKinds } from "./refresh-kinds.ts";

const gateOf = (name: string) => (env as unknown as { readonly GATE: Gates }).GATE.getByName(name);

const Asked = Schema.Struct({
  gate: Schema.String,
  refreshes: Schema.Array(Schema.Literals(refreshKinds)),
});

const refreshedBehind = (gate: string, kind: RefreshKind, index: number) =>
  Effect.gen(function* () {
    const store = yield* CatalogStore.make(`refreshing/${index}`);
    const stored = yield* store.publish("first", { page: [["a"]] });
    yield* CatalogStore.kept(stored, {
      freshFor: Duration.zero,
      staleFor: Duration.days(1),
      waits: true,
      background: true,
      refresh: () =>
        kind === "fails"
          ? Effect.fail("the refresh failed")
          : kind === "interrupted"
            ? Effect.interrupt
            : Effect.promise(() => gateOf(gate).pass()).pipe(
                kind === "stuck" ? Effect.uninterruptible : Effect.interruptible,
                Effect.andThen(store.publish("second", { page: [["b"]] })),
                Effect.mapError(String),
              ),
      failed: () => "the refresh failed",
    });
  });

const Relisted = Schema.Struct({
  gate: Schema.String,
  copy: Schema.Number,
  together: Schema.Number,
  fails: Schema.Boolean,
  prefix: Schema.String,
  transaction: Schema.Literals(["none", "commits", "rolls back"]),
  held: Schema.String,
});

const inTransaction =
  ({ transaction, held }: typeof Relisted.Type) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    transaction === "none"
      ? effect
      : Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.gen(function* () {
            const listed = yield* Deferred.make<A, E>();
            yield* sql
              .withTransaction(
                Deferred.into(effect, listed).pipe(
                  Effect.andThen(
                    held === "" ? Effect.void : Effect.promise(() => gateOf(held).pass()),
                  ),
                  Effect.andThen(
                    transaction === "commits" ? Effect.void : Effect.fail("rolled back"),
                  ),
                ),
              )
              .pipe(Effect.ignore);
            return yield* Deferred.await(listed);
          }),
        );

const prefixed =
  (prefix: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    prefix === ""
      ? effect
      : Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
          Effect.provideService(
            effect,
            KeyValueStore.KeyValueStore,
            KeyValueStore.prefix(store, prefix),
          ),
        );

const relisted = ({ gate, copy, together, fails, prefix }: typeof Relisted.Type) =>
  Effect.gen(function* () {
    const store = yield* CatalogStore.make(`refreshing/${copy}`);
    const stored = yield* store.pointer;
    yield* Effect.promise(() => gateOf(gate).meet(together));
    const listed = yield* CatalogStore.kept(stored, {
      freshFor: Duration.zero,
      staleFor: Duration.days(1),
      waits: true,
      background: true,
      refresh: () =>
        Effect.promise(() => gateOf(gate).pass()).pipe(
          Effect.onInterrupt(() => Effect.promise(() => gateOf(gate).stop())),
          Effect.andThen(
            fails
              ? Effect.fail("the refresh failed")
              : Effect.mapError(store.publish("second", { page: [["b"]] }), String),
          ),
        ),
      failed: () => "the refresh failed",
      noteFailure: (held, failure) => store.failed(held, failure),
      begin: (held, failure) => store.begin(held, failure),
    });
    return listed.revision;
  }).pipe(prefixed(prefix));

const app = HttpRouter.use((router) =>
  Effect.gen(function* () {
    yield* router.add(
      "POST",
      "/relist",
      Effect.gen(function* () {
        const asked = yield* HttpServerRequest.schemaBodyJson(Relisted);
        return HttpServerResponse.text(yield* inTransaction(asked)(relisted(asked)));
      }).pipe(Effect.orDie),
    );
    yield* router.add(
      "POST",
      "/store",
      Effect.gen(function* () {
        const { prefix } = yield* HttpServerRequest.schemaBodyJson(
          Schema.Struct({ prefix: Schema.String }),
        );
        for (const copy of [0, 1])
          yield* Effect.flatMap(CatalogStore.make(`refreshing/${copy}`), (store) =>
            store.publish("first", { page: [["a"]] }),
          ).pipe(prefixed(prefix));
        return HttpServerResponse.text("stored");
      }).pipe(Effect.orDie),
    );
    yield* router.add(
      "POST",
      "/list",
      Effect.gen(function* () {
        const { gate, refreshes } = yield* HttpServerRequest.schemaBodyJson(Asked);
        yield* Effect.forEach(refreshes, (kind, index) => refreshedBehind(gate, kind, index), {
          discard: true,
        });
        return HttpServerResponse.text("listed");
      }).pipe(Effect.orDie),
    );
    yield* router.add(
      "GET",
      "/revision",
      Effect.gen(function* () {
        const store = yield* CatalogStore.make("refreshing/0");
        return HttpServerResponse.text((yield* store.pointer)?.revision ?? "none");
      }).pipe(Effect.orDie),
    );
  }),
);

const built = { migrations: {}, appsVersion: "2.0.0", effectVersion: "4.2.1" };
export const Brief = makeEntrypoint(app as never, built, { backgroundMs: 50 });
export const Patient = makeEntrypoint(app as never, built, { backgroundMs: 600_000 });
