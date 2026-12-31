import { env } from "cloudflare:workers";
import { Duration, Effect, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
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
                Effect.andThen(store.publish("second", { page: [["b"]] })),
                Effect.mapError(String),
              ),
      failed: () => "the refresh failed",
    });
  });

const app = HttpRouter.use((router) =>
  Effect.gen(function* () {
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
