import { emptyDatabase } from "@executor-js/lab";
import { Effect, Layer } from "effect";
import { SqlClient, Statement } from "effect/sql";
import { AppId, OwnerId, ToolName, VersionId } from "../src/contracts/shared.ts";
import { ToolSearchListing } from "../src/contracts/tools.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { supersededRetentionMillis } from "../src/implementation/tool-search-store.ts";

export interface IndexWrite {
  readonly app: string;
  readonly target: string;
  readonly listing: string;
  readonly at: number;
  readonly tools: string;
}

export interface IndexedListing {
  readonly listing: string;
  readonly at: number;
  readonly tools: string;
  readonly superseded: boolean;
}

export const searchIndexWrites = Effect.gen(function* () {
  const services = yield* Layer.build(emptyDatabase());
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const version = VersionId.make("dpl_search");
    const write = ({ app, target, listing, at, tools }: IndexWrite) =>
      storage.toolSearch.write(
        {
          listing: ToolSearchListing.make(listing),
          owner: OwnerId.make("organization:one"),
          app: AppId.make(`app_${app}`),
          version,
          target,
          at,
          digest: tools,
          routers: [],
        },
        {
          definitions: [],
          tools: [
            {
              name: ToolName.make(tools),
              readOnly: true,
              terms: [tools],
              signature: tools,
              tool: {
                app: AppId.make(`app_${app}`),
                version,
                name: ToolName.make(tools),
                description: tools,
                inputSchema: {},
              },
              definitions: [],
            },
          ],
        },
      );
    return {
      write,
      statements: (input: IndexWrite) =>
        Effect.gen(function* () {
          let sent = 0;
          yield* write(input).pipe(
            Effect.provideService(Statement.CurrentTransformer, (statement) =>
              Effect.sync(() => {
                sent += 1;
                return statement;
              }),
            ),
          );
          return sent;
        }),
      passRetention: sql`update executor_tool_search_listings
        set superseded = superseded - ${supersededRetentionMillis + 1}
        where superseded is not null`.pipe(Effect.asVoid),
      clear: Effect.gen(function* () {
        yield* sql`delete from executor_tool_search`;
        yield* sql`delete from executor_tool_search_listings`;
      }),
      listings: sql<IndexedListing>`select l.listing, l.at::float8 as at,
          (select string_agg(s.name, ',') from executor_tool_search s
            where s.listing = l.listing) as tools,
          l.superseded is not null as superseded
        from executor_tool_search_listings l order by l.listing`,
      toolRows: sql<{ readonly listing: string }>`select listing from executor_tool_search
        order by listing`.pipe(Effect.map((rows) => rows.map(({ listing }) => listing))),
    };
  }).pipe(Effect.provideContext(services));
});
