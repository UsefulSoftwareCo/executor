import { Effect, Exit, Layer } from "effect";
import {
  AuthenticationUnavailable,
  CurrentPrincipal,
  SessionAuthentication,
} from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationRemovals } from "../src/contracts/organization-removal.ts";
import { eraseHoldsWithoutOwner } from "../src/implementation/organization-removals.ts";
import { previewUserRemoval, removeUser } from "../src/implementation/user-removal.ts";
import { OrganizationId } from "../src/contracts/organization.ts";
import { withRemovals } from "./organization-hold.ts";

const organization = OrganizationId.make("org_gone");
const people = ["usr_owner", "usr_admin", "usr_other", "usr_unknown"] as const;

export const whoCanRestore = withRemovals((sql, removals) =>
  Effect.gen(function* () {
    const outcomes: Record<string, unknown> = {};
    for (const person of people) {
      yield* sql`delete from hosted_organization_removal`;
      yield* removals.hold(organization, { by: "usr_owner", period: "14 days" });
      const listed = (yield* removals.heldFor(person)).map(({ id, name, slug }) => ({
        id,
        name,
        slug,
      }));
      const restored = yield* removals.restore(organization, person);
      const left = yield* removals.read(organization);
      outcomes[person] = { listed, restored, returned: left === null };
    }
    return outcomes;
  }),
);

export const whoCanDelete = withRemovals((_sql, removals) =>
  Effect.gen(function* () {
    const held: Array<string> = [];
    for (const person of ["usr_admin", "usr_other", "usr_unknown", "usr_owner"]) {
      yield* Effect.ignore(removals.hold(organization, { by: person, period: "14 days" }));
      if ((yield* removals.read(organization)) !== null) held.push(person);
    }
    return held;
  }),
);

export const restoreWhile = (status: "erasing" | "running" | "done") =>
  withRemovals((sql, removals) =>
    Effect.gen(function* () {
      yield* removals.hold(organization, { by: "usr_owner", period: "14 days" });
      yield* sql`update hosted_organization_removal
        set status = ${status}, finished_at = ${status === "done" ? sql`now()` : null}`;
      return {
        listed: (yield* removals.heldFor("usr_owner")).length,
        restored: yield* removals.restore(organization, "usr_owner"),
        erased: (yield* removals.erase(organization, "usr_owner")) !== null,
        kept: (yield* removals.read(organization))?.status === status,
      };
    }),
  );

export const whoCanErase = withRemovals((sql, removals) =>
  Effect.gen(function* () {
    const outcomes: Record<string, unknown> = {};
    for (const person of people) {
      yield* sql`delete from hosted_organization_removal`;
      const hold = yield* removals.hold(organization, { by: "usr_owner", period: "14 days" });
      const erased = yield* removals.erase(organization, person);
      const [record] = yield* sql`select status, erase_at <= now() as due
        from hosted_organization_removal`;
      outcomes[person] = {
        ...record,
        newRun: erased !== null && erased.instance !== hold.instance,
        restored: yield* removals.restore(organization, person),
      };
    }
    return outcomes;
  }),
);

export type BeforeDeletion =
  | "restored-without-second-owner"
  | "without-second-owner"
  | "nothing"
  | "second-owner"
  | "restored"
  | "held-again-with-second-owner"
  | "deletion-fails"
  | "restored-while-leaving";

export const accountDeletedDuringHold = (options: {
  readonly person: string;
  readonly before: BeforeDeletion;
}) =>
  withRemovals((sql, removals) =>
    Effect.gen(function* () {
      yield* sql`create table hosted_account_access (account_id text, organization_id text,
        personal_user_id text)`;
      yield* sql`delete from member where "organizationId" = 'org_other'`;
      yield* sql`insert into member values ('m4', 'org_other', ${options.person}, 'owner')`;
      const hold = removals.hold(organization, { by: "usr_owner", period: "14 days" });
      const secondOwner = sql`insert into member values ('m5', 'org_gone', 'usr_second', 'owner')`;
      if (
        ["second-owner", "restored-without-second-owner", "without-second-owner"].includes(
          options.before,
        )
      )
        yield* secondOwner;
      yield* hold;
      const checked: Array<string> = [];
      const checkingLive = Effect.gen(function* () {
        if (
          options.before === "restored-without-second-owner" ||
          options.before === "without-second-owner"
        )
          yield* sql`delete from member where "userId" = 'usr_second'`;
        if (options.before === "restored-without-second-owner")
          yield* removals.restore(organization, "usr_owner");
        if (options.before !== "restored" && options.before !== "held-again-with-second-owner")
          return;
        yield* removals.restore(organization, "usr_owner");
        if (options.before === "restored") return;
        yield* secondOwner;
        yield* hold;
      }).pipe(Effect.orDie);
      const { previewed, removed } = yield* Effect.all({
        previewed: Effect.map(previewUserRemoval, ({ organizations }) =>
          organizations.map(({ id, outcome }) => `${id} ${outcome}`),
        ),
        removed: Effect.exit(removeUser),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(GroupDatabase, Effect.succeed(sql)),
            Layer.succeed(OrganizationRemovals, removals),
            Layer.succeed(CurrentPrincipal, {
              userId: options.person,
            } as CurrentPrincipal["Service"]),
            Layer.succeed(SessionAuthentication, {
              removeUser: (user: string) =>
                Effect.gen(function* () {
                  if (options.before === "deletion-fails")
                    return yield* new AuthenticationUnavailable();
                  if (options.before === "restored-while-leaving")
                    yield* removals.restore(organization, user);
                  yield* sql`delete from member where "userId" = ${user}`;
                }).pipe(Effect.catchTag("SqlError", Effect.die)),
            } as unknown as SessionAuthentication["Service"]),
            Layer.succeed(
              HostedExecutor,
              Effect.succeed({
                owners: {
                  check: ({ owner }: { readonly owner: string }) =>
                    Effect.andThen(
                      Effect.sync(() => void checked.push(owner)),
                      checkingLive,
                    ),
                },
              } as never),
            ),
          ),
        ),
      );
      yield* eraseHoldsWithoutOwner(sql);
      const state = (id: OrganizationId) =>
        Effect.map(removals.read(id), (record) => record?.status ?? "live");
      return {
        previewed,
        checked,
        deleted: Exit.isSuccess(removed),
        held: yield* state(organization),
        other: yield* state(OrganizationId.make("org_other")),
      };
    }),
  );
