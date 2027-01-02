import { emptyDatabase } from "@executor-js/lab";
import { Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { SqlClient, Statement } from "effect/sql";
import { AccountId, AppId, OwnerId, ToolName, VersionId } from "../src/contracts/shared.ts";
import {
  ToolSearchListing,
  type ToolSearchInput,
  type ToolSearchScope,
  type ToolSearchTarget,
} from "../src/contracts/tools.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeToolSearch } from "../src/implementation/tool-search.ts";

export interface IndexedTool {
  readonly name: string;
  readonly words: ReadonlyArray<string>;
  readonly readOnly: boolean;
  readonly kindConfirmed?: boolean;
  readonly takesAccount?: boolean;
}

export interface IndexedApp {
  readonly owner: string;
  readonly app: string;
  readonly listing: string;
  readonly at?: number;
  readonly account?: string;
  readonly tools: ReadonlyArray<IndexedTool>;
}

export interface SearchedApp {
  readonly app: IndexedApp;
  readonly labels: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<ToolSearchScope>;
}

interface PlanStep {
  readonly "Actual Rows": number;
  readonly "Actual Loops": number;
  readonly "Rows Removed by Filter"?: number;
  readonly "Rows Removed by Join Filter"?: number;
  readonly Plans?: ReadonlyArray<PlanStep>;
}
interface Explained {
  readonly "QUERY PLAN": ReadonlyArray<{ readonly Plan: PlanStep }>;
}
const steps = (step: PlanStep): ReadonlyArray<PlanStep> => [
  step,
  ...(step.Plans ?? []).flatMap(steps),
];
const handled = (step: PlanStep) =>
  step["Actual Loops"] *
  (step["Actual Rows"] +
    (step["Rows Removed by Filter"] ?? 0) +
    (step["Rows Removed by Join Filter"] ?? 0));

const accounts = { app: {} };
const chosenAccount = {
  type: "object",
  anyOf: [
    {
      type: "object",
      properties: {
        accountId: { type: "string", const: "acc_home" },
        input: { type: "object" },
      },
      required: ["accountId", "input"],
    },
  ],
};
const version = VersionId.make("dpl_search");

export const rankedSearch = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(emptyDatabase(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  );
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const search = makeToolSearch({ store: storage.toolSearch, crypto: yield* hostCrypto });
    let runs = 0;
    const page = (
      apps: ReadonlyArray<SearchedApp>,
      input: Pick<ToolSearchInput, "query" | "offset" | "limit">,
    ) =>
      search.page({
        ...input,
        targets: apps.map(({ app, labels, scopes }): ToolSearchTarget => ({
          listing: ToolSearchListing.make(app.listing),
          app: AppId.make(`app_${app.app}`),
          accounts,
          labels,
          scopes,
        })),
      });
    return {
      nextRun: Effect.sync(() => (runs += 1)),
      index: ({ owner, app, listing, at = 1, account, tools }: IndexedApp) =>
        search
          .index(
            {
              listing: ToolSearchListing.make(listing),
              owner: OwnerId.make(owner),
              app: AppId.make(`app_${app}`),
              version,
              at,
              accounts:
                account === undefined
                  ? accounts
                  : { app: { service: [AccountId.make(`acc_${account}`)] } },
            },
            {
              catalog: { version, accounts },
              items: tools.map((tool) => ({
                app: AppId.make(`app_${app}`),
                version,
                name: ToolName.make(tool.name),
                description: tool.words.join(" "),
                ...(tool.readOnly ? { readOnly: true } : {}),
                ...(tool.kindConfirmed ? { kindConfirmed: true } : {}),
                inputSchema: tool.takesAccount === true ? chosenAccount : { type: "object" },
              })),
              routers: [],
            },
          )
          .pipe(Effect.provideContext(services)),
      search: page,
      takesAccount: (app: string, scopes: ReadonlyArray<ToolSearchScope>) =>
        Effect.map(
          search.page({
            targets: [
              {
                listing: ToolSearchListing.make(""),
                app: AppId.make(`app_${app}`),
                accounts,
                labels: [],
                scopes,
              },
            ],
            query: "",
            offset: 0,
            limit: 1,
            takesAccount: true,
          }),
          ({ lists }) => lists?.includes(0) === true,
        ),
      rowsPerStep: (...input: Parameters<typeof page>) =>
        Effect.gen(function* () {
          const sent: Array<Statement.Statement<unknown>> = [];
          yield* page(...input).pipe(
            Effect.provideService(Statement.CurrentTransformer, (statement) =>
              Effect.sync(() => {
                sent.push(statement);
                return statement;
              }),
            ),
          );
          const explained = yield* Effect.forEach(
            sent,
            (statement) => sql<Explained>`explain (analyze, timing off, format json) ${statement}`,
          );
          return explained
            .flat()
            .flatMap((row) => row["QUERY PLAN"].flatMap(({ Plan }) => steps(Plan)))
            .map(handled);
        }),
      gatherStatistics: sql`vacuum analyze`.pipe(Effect.asVoid),
      rowsRead: Effect.gen(function* () {
        yield* sql`select pg_stat_force_next_flush()`;
        const [read] = yield* sql<{ tools: number; wordEntries: number }>`
          select (seq_tup_read + idx_tup_fetch)::int as tools,
            (select idx_tup_read::int from pg_stat_user_indexes
              where indexrelname = 'executor_tool_search_terms') as "wordEntries"
          from pg_stat_user_tables where relname = 'executor_tool_search'`;
        return read ?? { tools: 0, wordEntries: 0 };
      }),
    };
  }).pipe(Effect.provideContext(services));
});
