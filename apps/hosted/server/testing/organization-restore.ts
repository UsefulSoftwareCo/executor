import { Effect, Exit, Layer } from "effect";
import {
  AuthenticationUnavailable,
  CurrentPrincipal,
  SessionAuthentication,
} from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationRemovals } from "../src/contracts/organization-removal.ts";
import {
  eraseDueHolds,
  eraseHoldsWithoutOwner,
} from "../src/implementation/organization-removals.ts";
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
      const hold = yield* removals.hold(organization, { by: "usr_owner", period: "14 days" });
      const deletion = hold.instance;
      const listed = (yield* removals.heldFor(person)).map(({ id, name, slug, ...held }) => ({
        id,
        name,
        slug,
        thisDeletion: held.deletion === deletion,
      }));
      const restored = yield* removals.restore(organization, { owner: person, deletion });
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
      const hold = yield* removals.hold(organization, { by: "usr_owner", period: "14 days" });
      const from = { owner: "usr_owner", deletion: hold.instance };
      yield* sql`update hosted_organization_removal
        set status = ${status}, finished_at = ${status === "done" ? sql`now()` : null}`;
      return {
        listed: (yield* removals.heldFor("usr_owner")).length,
        restored: yield* removals.restore(organization, from),
        erased: (yield* removals.erase(organization, from)) !== null,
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
      const from = { owner: person, deletion: hold.instance };
      const erased = yield* removals.erase(organization, from);
      const [record] = yield* sql`select status, erase_at <= now() as due
        from hosted_organization_removal`;
      outcomes[person] = {
        ...record,
        newRun: erased !== null && erased.instance !== hold.instance,
        restored: yield* removals.restore(organization, from),
      };
    }
    return outcomes;
  }),
);

export const answerToEarlierDeletion = withRemovals((_sql, removals) =>
  Effect.gen(function* () {
    const hold = removals.hold(organization, { by: "usr_owner", period: "14 days" });
    const earlier = { owner: "usr_owner", deletion: (yield* hold).instance };
    const later = { owner: "usr_owner", deletion: "" };
    yield* removals.restore(organization, earlier);
    later.deletion = (yield* hold).instance;
    return {
      earlierErases: (yield* removals.erase(organization, earlier)) !== null,
      earlierRestores: yield* removals.restore(organization, earlier),
      stillHeld: (yield* removals.read(organization))?.status === "held",
      laterRestores: yield* removals.restore(organization, later),
    };
  }),
);

export const dueHolds = withRemovals((sql) =>
  Effect.gen(function* () {
    for (const [id, status, deleted, due] of [
      ["org_due", "held", "14 days 1 minute", "1 minute"],
      ["org_early", "held", "13 days 23 hours", "1 minute"],
      ["org_later", "held", "20 days", "-1 minute"],
      ["org_old", "running", "30 days", "16 days"],
    ])
      yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at)
        values (${id}, 'run', ${status}, now() - ${deleted}::interval, now() - ${due}::interval)`;
    yield* eraseDueHolds(sql, 10);
    return yield* sql`select organization_id, status,
        instance_id = 'restartable-' || organization_id as restartable,
        status = 'erasing' and erase_at > now() - interval '30 seconds' as fresh
      from hosted_organization_removal order by organization_id`;
  }),
);

export const manyDueHolds = withRemovals((sql) =>
  Effect.gen(function* () {
    yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at)
      select 'org_' || number, 'run', 'held', now() - interval '20 days',
        now() - number * interval '1 minute'
      from generate_series(1, 105) number`;
    yield* sql`insert into member select 'due_' || number, 'org_' || number, 'usr_owner', 'owner'
      from generate_series(1, 105) number`;
    yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at)
      select 'org_by_hand_' || number, 'run', 'erasing', now() - interval '2 days', now()
      from generate_series(1, 4) number`;
    const erased = Effect.gen(function* () {
      yield* eraseDueHolds(sql, 10);
      const rows = yield* sql`select 1 from hosted_organization_removal
        where status = 'erasing' and organization_id not like 'org_by_hand_%'`;
      return rows.length;
    });
    const hourLater = sql`update hosted_organization_removal
      set started_at = started_at - interval '61 minutes', erase_at = erase_at - interval '61 minutes'
      where status = 'erasing' and organization_id not like 'org_by_hand_%'`;
    const first = yield* erased;
    const longestOverdue = yield* sql`select organization_id from hosted_organization_removal
      where status = 'erasing' and organization_id not like 'org_by_hand_%' order by organization_id`;
    const sameHour = yield* erased;
    yield* hourLater;
    const nextHour = yield* erased;
    for (let hour = 2; hour < 20; hour += 1) yield* Effect.andThen(hourLater, erased);
    yield* hourLater;
    const sameDay = yield* erased;
    yield* sql`update hosted_organization_removal set started_at = started_at - interval '25 hours',
      erase_at = erase_at - interval '25 hours' where status = 'erasing'`;
    const stillErasing = yield* erased;
    const finish = (ago: string) =>
      sql`update hosted_organization_removal set status = 'done',
        finished_at = now() - ${ago}::interval where status <> 'held'`;
    yield* finish("23 hours");
    const justFinished = yield* erased;
    yield* finish("25 hours");
    return {
      first,
      longestOverdue: longestOverdue.map((row) => row["organization_id"]),
      sameHour,
      nextHour,
      sameDay,
      stillErasing,
      justFinished,
      dayAfter: yield* erased,
    };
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
      const restoreBy = (owner: string) =>
        Effect.flatMap(removals.read(organization), (record) =>
          removals.restore(organization, { owner, deletion: record?.instance ?? "" }),
        );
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
        if (options.before === "restored-without-second-owner") yield* restoreBy("usr_owner");
        if (options.before !== "restored" && options.before !== "held-again-with-second-owner")
          return;
        yield* restoreBy("usr_owner");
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
                    yield* restoreBy(user).pipe(Effect.orDie);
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
