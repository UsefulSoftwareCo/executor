import type { NewFormatAccounts } from "@executor-js/sdk/core";
import { Context, type Effect } from "effect";
import type { SqlClient } from "effect/sql";

export type NewFormatAccountsFor = (
  sql: SqlClient.SqlClient,
  background: (work: Effect.Effect<void>) => void,
) => Effect.Effect<NewFormatAccounts, never>;

export const CloudExecutorAccounts = Context.Reference<NewFormatAccountsFor | undefined>(
  "executor/cloud/CloudExecutorAccounts",
  { defaultValue: () => undefined },
);
