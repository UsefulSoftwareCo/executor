import {
  AppRequirements,
  VersionId,
  makeExecutorStorage,
  type AccountRequirement,
} from "@executor-js/sdk/core";
import { Effect, Option, Record, Schema } from "effect";
import { SqlClient, type SqlError } from "effect/sql";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { requiredAccounts } from "../src/implementation/app-accounts.ts";

export interface SlotShape {
  readonly name: string;
  readonly scope: "user" | "app" | "unrecorded" | "unknown" | "null";
  readonly cardinality: "one" | "many" | "unrecorded";
  readonly provider: "recorded" | "unrecorded";
}

export const versionsDatabase = pgliteLayer();
export const versionId = (index: number) => VersionId.make(`dpl_${index}`);
export const unneeded = "only-the-full-read-needs-this";

export const requirements = (
  slots: ReadonlyArray<SlotShape>,
  text: { readonly icon?: string; readonly provider?: string } = {},
) => ({
  icons: [{ src: `https://icons.example/${text.icon ?? unneeded}` }],
  accounts: Object.fromEntries(
    slots.map(({ name, scope, cardinality, provider }) => [
      name,
      {
        ...(scope === "unrecorded" ? {} : { scope: scope === "null" ? null : scope }),
        ...(provider === "unrecorded" ? {} : { provider: "prv_any" }),
        definition: {
          name: text.provider ?? unneeded,
          auth: { key: { type: "secrets", label: "Key", fields: {} } },
        },
        ...(cardinality === "unrecorded" ? {} : { cardinality }),
      },
    ]),
  ),
});

const FullRow = Schema.Struct({ id: VersionId, requirements: AppRequirements });
const needed = ({ scope, provider, cardinality }: AccountRequirement) => ({
  scope,
  provider,
  cardinality,
});

export const storedVersions = (stored: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    for (const [index, value] of stored.entries())
      if (value !== undefined)
        yield* sql`insert into executor_deployments
          (id, code, owner, build, requirements, created_at, file_count)
          values (${versionId(index)}, 'code_any', 'organization:org_here', 'bld_any',
            ${JSON.stringify(value)}::json, now(), 1)`;
    const asked = stored.map((_value, index) => versionId(index));
    const sent: Array<unknown> = [];
    const watched = new Proxy(sql, {
      apply: (target, self, args) => {
        const statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError> = Reflect.apply(
          target,
          self,
          args,
        );
        return Effect.tap(statement, (rows) => Effect.sync(() => sent.push(...rows)));
      },
    });
    return {
      sent,
      required: requiredAccounts(asked).pipe(
        Effect.provideService(GroupDatabase, Effect.succeed(watched)),
        Effect.match({
          onSuccess: (answered) => ({ answered }),
          onFailure: (refused) => ({ refused }),
        }),
      ),
      fullRead: Effect.map(
        sql`select id, requirements from executor_deployments where ${sql.in("id", asked)}`,
        (rows) =>
          new Map(
            rows
              .flatMap((row) => Option.toArray(Schema.decodeUnknownOption(FullRow)(row)))
              .map(({ id, requirements: { accounts } }) => [
                id,
                { accounts: Record.map(accounts, needed) },
              ]),
          ),
      ),
    };
  });
