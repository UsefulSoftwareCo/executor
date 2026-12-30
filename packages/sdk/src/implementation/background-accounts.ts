import { Effect } from "effect";
import { AccountRequired, type AppAccounts } from "../contracts/apps.ts";
import type { AccountLinkRecord, ResourceLifecycle } from "../contracts/executor.ts";
import type { AccountId, AppId, VersionId } from "../contracts/shared.ts";
import type { Query } from "./database.ts";
import { fittingAccounts, plainAccount } from "./linked-accounts.ts";
import { ownedVersion } from "./tools.ts";

const linkedTo = (slot: string, links: ReadonlyArray<AccountLinkRecord>) =>
  links
    .filter((link) => link.requirement === slot)
    .map((link) => ({ id: link.account, provider: link.provider }));

export const backgroundAccounts = (
  db: Query,
  lifecycle: ResourceLifecycle | undefined,
  input: {
    readonly app: AppId;
    readonly version?: VersionId | undefined;
    readonly actor: string | undefined;
    readonly source?: AccountId | undefined;
  },
) =>
  Effect.gen(function* () {
    const { app, version } = yield* ownedVersion(db, { app: input.app, version: input.version });
    const requirements = Object.entries(version.requirements.accounts);
    const required = (scope: "app" | "user") =>
      requirements.filter(([, requirement]) => requirement.scope === scope);
    const resolved: {
      app: Record<string, ReadonlyArray<AccountId>>;
      user: Record<string, ReadonlyArray<AccountId>>;
    } = { app: {}, user: {} };
    const fail = (slot: string, scope: "app" | "user") =>
      new AccountRequired({ app: app.id, version: version.id, slot, scope });

    const appRequirements = required("app");
    if (appRequirements.length > 0) {
      const links = lifecycle === undefined ? [] : yield* lifecycle.appLinks({ app: app.id });
      for (const [slot, requirement] of appRequirements) {
        const linked = fittingAccounts(requirement, linkedTo(slot, links), input.source).map(
          (account) => account.id,
        );
        if (requirement.cardinality === "many") {
          resolved.app[slot] = linked;
          continue;
        }
        const account =
          input.source !== undefined && linked.includes(input.source)
            ? input.source
            : plainAccount(linked);
        if (account === undefined) return yield* fail(slot, "app");
        resolved.app[slot] = [account];
      }
    }

    if (input.actor === undefined) return { app: resolved.app } satisfies AppAccounts;
    const userRequirements = required("user");
    if (userRequirements.length === 0) return { app: resolved.app, user: {} } satisfies AppAccounts;
    const links =
      lifecycle === undefined
        ? []
        : yield* lifecycle.userLinks({ app: app.id, subject: input.actor });
    const appSource =
      input.source !== undefined &&
      Object.values(resolved.app).some((linked) => linked.includes(input.source as AccountId));
    if (
      input.source !== undefined &&
      !appSource &&
      lifecycle !== undefined &&
      !links.some((link) => link.account === input.source)
    )
      yield* lifecycle.sourceActorLost({
        app: app.id,
        account: input.source,
        actor: input.actor,
      });
    for (const [slot, requirement] of userRequirements) {
      const candidates = fittingAccounts(requirement, linkedTo(slot, links), input.source).map(
        (account) => account.id,
      );
      if (requirement.cardinality === "many") {
        resolved.user[slot] = candidates;
        continue;
      }
      const account =
        input.source !== undefined && !appSource && candidates.includes(input.source)
          ? input.source
          : plainAccount(candidates);
      if (account === undefined) return yield* fail(slot, "user");
      resolved.user[slot] = [account];
    }
    return resolved satisfies AppAccounts;
  });
