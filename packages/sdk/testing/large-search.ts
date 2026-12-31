import { PgliteClient } from "@effect/sql-pglite";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql";
import { AppId, OwnerId, VersionId } from "../src/contracts/shared.ts";
import { ToolSearchListing } from "../src/contracts/tools.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeToolSearch } from "../src/implementation/tool-search.ts";
import type { ToolListing } from "../src/implementation/listings.ts";

export { searchReadBytes } from "../src/implementation/tool-search-store.ts";

const accounts = { app: {} };
const version = VersionId.make("dpl_large");
const text = (kilobytes: number) => "detail ".repeat((kilobytes * 1000) / 7);

export interface LargeApp {
  readonly tools: number;
  readonly toolKilobytes: number;
  readonly routers: number;
  readonly routerKilobytes: number;
  readonly definitionKilobytes: number;
  readonly failing?: number;
}

export const largeSearch = Effect.gen(function* () {
  const pg = yield* Effect.acquireRelease(
    Effect.sync(() => new PGlite()),
    (live) => Effect.promise(() => live.close()),
  );
  const read = { bytes: 0 };
  const query = pg.query.bind(pg);
  pg.query = (async (statement: string, ...rest: ReadonlyArray<never>) => {
    const answered = await query(statement, ...rest);
    read.bytes = Math.max(read.bytes, Buffer.byteLength(JSON.stringify(answered.rows)));
    return answered;
  }) as typeof pg.query;
  const services = yield* Layer.build(
    Layer.mergeAll(
      PgliteClient.layer({ liveClient: pg }),
      SecureRandom.layerWebCrypto,
      Digest.layerWebCrypto,
    ),
  );
  return yield* Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const sql = yield* SqlClient.SqlClient;
    const search = makeToolSearch({ store: storage.toolSearch, crypto: yield* hostCrypto });
    const largest = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        read.bytes = 0;
        return Effect.map(work, (value) => ({ value, bytes: read.bytes }));
      });
    const name = (index: number) => `report_${String(index).padStart(3, "0")}`;
    return {
      name,
      index: (listing: string, large: LargeApp) => {
        const definition = { type: "string", description: text(large.definitionKilobytes) };
        const router = (index: number) => `part${index % large.routers}`;
        return search.index(
          {
            listing: ToolSearchListing.make(listing),
            owner: OwnerId.make("owner_large"),
            app: AppId.make(`app_${listing}`),
            version,
            accounts,
            at: 1,
          },
          {
            catalog: { version, accounts },
            routers: Array.from({ length: large.routers }, (_, index) => ({
              path: `part${index}`,
              title: `Part ${index}`,
              tags: { note: text(large.routerKilobytes) },
              ...(index === large.failing
                ? { error: { _tag: "ProviderError", reason: "unavailable" } }
                : {}),
            })),
            items: Array.from({ length: large.tools }, (_, index) => ({
              app: `app_${listing}`,
              version,
              name: name(index),
              router: router(index),
              description: "Report on sales",
              readOnly: true,
              inputSchema: {
                type: "object",
                properties: { query: { $ref: "#/$defs/Query" } },
                $defs: { Query: definition },
                $comment: text(large.toolKilobytes),
              },
            })),
          } as unknown as ToolListing,
        );
      },
      page: (listing: string, offset: number, limit: number) =>
        largest(
          search.page({
            query: "",
            offset,
            limit,
            targets: [
              {
                listing: ToolSearchListing.make(listing),
                app: AppId.make(`app_${listing}`),
                accounts,
                labels: [],
                scopes: [],
              },
            ],
          }),
        ),
      kept: (listing: string) =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly target: string }>`
            select target from executor_tool_search_listings where listing = ${listing}`;
          const wanted = { listing: ToolSearchListing.make(listing), target: row?.target ?? "" };
          return yield* largest(storage.toolSearch.listings([wanted]));
        }),
    };
  }).pipe(Effect.provide(services));
});
