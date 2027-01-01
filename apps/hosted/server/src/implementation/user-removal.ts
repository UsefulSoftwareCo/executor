import { Effect, Option, Schema } from "effect";
import { AccountId, StorageError } from "@executor-js/sdk/core";
import { SessionAuthentication, CurrentPrincipal, CurrentUserId } from "../contracts/auth.ts";
import { fullAuthority } from "@executor-js/authorization";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import {
  CurrentOrganization,
  OrganizationId,
  OrganizationRole,
  organizationOwner,
} from "../contracts/organization.ts";
import { OrganizationRemovals } from "../contracts/organization-removal.ts";
import {
  UserRemovalBlocked,
  type UserRemovalOrganization,
  type UserRemovalOutcome,
} from "../contracts/user-removal.ts";
import { removeAccount } from "./accounts.ts";
import { removeAppLinksOf } from "./app-accounts.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { policyDatabase } from "./resource-policy.ts";

const Membership = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  slug: Schema.String,
  role: OrganizationRole,
  members: Schema.Number,
  owners: Schema.Number,
  held: Schema.Boolean,
});
const PersonalAccount = Schema.Struct({ account: AccountId, organization: OrganizationId });

const outcome = (membership: typeof Membership.Type): UserRemovalOutcome =>
  membership.held
    ? membership.role === "owner" && membership.owners === 1
      ? "delete"
      : "leave"
    : membership.members === 1
      ? "delete"
      : membership.role === "owner" && membership.owners === 1
        ? "blocked"
        : "leave";

const plan = (user: string) =>
  Effect.gen(function* () {
    const sql = yield* policyDatabase;
    const organizations = yield* sql`select o.id, o.name, o.slug, m.role,
        (select count(*)::int from member x where x."organizationId" = o.id) as members,
        (select count(*)::int from member x where x."organizationId" = o.id and x.role = 'owner') as owners,
        r.organization_id is not null as held
      from member m join organization o on o.id = m."organizationId"
      left join hosted_organization_removal r on r.organization_id = o.id
      where m."userId" = ${user} and coalesce(r.status, 'held') = 'held'
      order by o.name, o.id`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Membership))),
      Effect.mapError(() => new StorageError()),
    );
    const listed: ReadonlyArray<
      UserRemovalOrganization & Pick<typeof Membership.Type, "role" | "held">
    > = organizations.map((membership) => ({
      id: membership.id,
      name: membership.name,
      slug: membership.slug,
      role: membership.role,
      held: membership.held,
      outcome: outcome(membership),
    }));
    const left = listed.filter((entry) => entry.outcome === "leave").map((entry) => entry.id);
    const accounts =
      left.length === 0
        ? []
        : yield* sql`select account_id as account, organization_id as organization
            from hosted_account_access
            where personal_user_id = ${user}
              and organization_id in ${sql.in(left)}
            order by organization_id, account_id`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PersonalAccount))),
            Effect.mapError(() => new StorageError()),
          );
    return { organizations: listed, accounts };
  });

export const previewUserRemoval = Effect.gen(function* () {
  const principal = yield* CurrentPrincipal;
  const planned = yield* plan(principal.userId);
  return {
    organizations: planned.organizations
      .filter(({ held, role }) => !held || role === "owner")
      .map(({ role: _role, held: _held, ...entry }) => entry),
    personalAccounts: planned.accounts.length,
  };
});

export const removeUser = Effect.gen(function* () {
  const principal = yield* CurrentPrincipal;
  const user = principal.userId;
  const planned = yield* plan(user);
  const blocked = planned.organizations.filter((entry) => entry.outcome === "blocked");
  if (blocked.length > 0)
    return yield* new UserRemovalBlocked({ organizations: blocked.map((entry) => entry.name) });
  const executor = yield* Effect.flatten(HostedExecutor);
  const sql = yield* policyDatabase;
  const deleted = planned.organizations.filter((entry) => entry.outcome === "delete");
  for (const organization of deleted)
    if (!organization.held)
      yield* executor.owners.check({ owner: organizationOwner(organization.id) });
  for (const organization of planned.organizations) {
    if (organization.outcome !== "leave") continue;
    const owner = organizationOwner(organization.id);
    for (const { account } of planned.accounts.filter(
      (entry) => entry.organization === organization.id,
    )) {
      if (yield* removeAppLinksOf(executor, sql, account))
        yield* Effect.serviceOption(ScheduleWakeup).pipe(
          Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: (wake) => wake })),
        );
      yield* removeAccount({ owner, account }).pipe(
        Effect.catchTag("AccountNotFound", () => Effect.void),
        Effect.provideService(CurrentOrganization, {
          organization: organization.id,
          role: organization.role,
          owner,
        }),
        Effect.provideService(CurrentUserId, user),
        Effect.provideService(CurrentPolicy, fullAuthority),
      );
    }
  }
  const removals = yield* OrganizationRemovals;
  const begun = yield* removals.beginForLastOwner(
    user,
    deleted.filter(({ held }) => !held).map(({ id }) => id),
  );
  yield* (yield* SessionAuthentication).removeUser(user);
  // external: until the account is gone its owner could still restore an organization, which would then belong to nobody.
  const restored = yield* removals
    .beginWithoutOwner(deleted.filter(({ held }) => held).map(({ id }) => id))
    .pipe(
      Effect.catch(() =>
        Effect.as(
          Effect.logError("Organizations may be left without an owner after an account deletion", {
            organizations: deleted.filter(({ held }) => held).map(({ id }) => id),
          }),
          [],
        ),
      ),
    );
  return {
    removed: {
      organizations: deleted.map(({ id }) => id),
      personalAccounts: planned.accounts.length,
    },
    begun: [...begun, ...restored],
  };
});
