import { AccountId } from "@executor-js/sdk/core";
import { permittedAppIds } from "@executor-js/authorization";
import { callerLinkedAccounts } from "../app-accounts.ts";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, type HttpServerResponse } from "effect/http";
import {
  AccountTargets,
  RequireAccountDelete,
  RequireAccountInspect,
  RequireAccountReconnect,
  RequireAccountRename,
  RequireAccountUse,
  type AccountAction,
  type AccountProof,
} from "../../contracts/account-grants.ts";
import { CurrentPolicy } from "../../contracts/authorization.ts";
import { HostedExecutor } from "../../contracts/executor.ts";
import { OrganizationForbidden, organizationOwner } from "../../contracts/organization.ts";
import {
  currentResourceAuthority,
  ownedAccountIds,
  personalAccountIds,
  visibleAppsAs,
  type ResourceAuthority,
} from "../resource-policy.ts";

/**
 * external: which accounts the caller may act on, read once for all of them: the caller's own
 * accounts, and under a policy scoped to some apps only those linked to an app it reaches.
 * Every account grant checks one account through this, so a list offers what a grant allows.
 */
const reachableAmong = (actor: ResourceAuthority, owned: ReadonlySet<AccountId>) =>
  Effect.gen(function* () {
    const scope = yield* CurrentPolicy;
    if (scope.tools.kind === "all" || owned.size === 0) return owned;
    const executor = yield* Effect.flatten(HostedExecutor);
    const apps = yield* executor.apps.list({
      owner: organizationOwner(actor.organization),
      ids: permittedAppIds(scope),
    });
    const reachable = yield* visibleAppsAs(actor, apps);
    const linked = new Set(
      (yield* callerLinkedAccounts(reachable.map((app) => app.id))).map((entry) => entry.id),
    );
    return new Set([...owned].filter((account) => linked.has(account)));
  });

export const accessibleAccounts = (accounts: ReadonlyArray<AccountId>) =>
  Effect.gen(function* () {
    const actor = yield* currentResourceAuthority;
    return yield* reachableAmong(actor, yield* ownedAccountIds(accounts, actor));
  });

export const accessiblePersonalAccounts = Effect.gen(function* () {
  const actor = yield* currentResourceAuthority;
  return yield* reachableAmong(actor, yield* personalAccountIds(actor));
});

const checkAccountAccess = (account: AccountId) =>
  Effect.gen(function* () {
    const actor = yield* currentResourceAuthority;
    if (!(yield* accessibleAccounts([account])).has(account))
      return yield* new OrganizationForbidden();
    return { owner: organizationOwner(actor.organization), account };
  });

const grant = <A extends AccountAction>(action: A) =>
  Effect.flatMap(AccountTargets[action], ({ account }) =>
    Effect.map(checkAccountAccess(account), (checked) => checked as AccountProof<A>),
  );

export const AccountGrants = {
  inspect: grant("inspect"),
  use: grant("use"),
  reconnect: grant("reconnect"),
  rename: grant("rename"),
  delete: grant("delete"),
};

const target =
  <A extends AccountAction>(action: A) =>
  <E, R>(response: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const account = yield* Schema.decodeUnknownEffect(AccountId)(params.account).pipe(
        Effect.mapError(() => new OrganizationForbidden()),
      );
      return yield* Effect.provideService(response, AccountTargets[action], { account });
    });

export const requireAccountTargetLive = Layer.mergeAll(
  Layer.succeed(RequireAccountInspect, target("inspect")),
  Layer.succeed(RequireAccountUse, target("use")),
  Layer.succeed(RequireAccountReconnect, target("reconnect")),
  Layer.succeed(RequireAccountRename, target("rename")),
  Layer.succeed(RequireAccountDelete, target("delete")),
);
