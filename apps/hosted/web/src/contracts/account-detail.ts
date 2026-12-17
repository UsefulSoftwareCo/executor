import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import type { AccountId } from "@executor-js/sdk";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import { Data, Effect } from "effect";
import { Atom } from "effect/reactivity";
import { HostedClient } from "./api.ts";
import { protectedQuery } from "./protected-query.ts";

export class AccountKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly account: AccountId;
}> {}
const accountQuery = Atom.family((key: AccountKey) =>
  HostedClient.query("accounts", "get", hydrated({ params: key })).pipe(
    revalidated,
    settles,
    protectedQuery,
  ),
);
export const accountAtom = (key: {
  readonly organization: OrganizationReference;
  readonly account: AccountId;
}) => accountQuery(new AccountKey(key));
export const freshAccountAtom = (key: {
  readonly organization: OrganizationReference;
  readonly account: AccountId;
}) =>
  HostedClient.runtime
    .atom(Effect.flatMap(HostedClient, (client) => client.accounts.get({ params: key })))
    .pipe(settles);
