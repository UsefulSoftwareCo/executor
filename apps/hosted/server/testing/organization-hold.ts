import { emptyDatabase } from "@executor-js/lab";
import { type Duration, Effect, Exit, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { CurrentUserId, SessionAuthentication } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  CurrentOrganization,
  OrganizationIcons,
  OrganizationId,
  organizationOwner,
} from "../src/contracts/organization.ts";
import {
  OrganizationBilling,
  OrganizationEmails,
  OrganizationHoldPeriod,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  type OrganizationRemovalStepRunner,
} from "../src/contracts/organization-removal.ts";
import {
  beginOrganizationRemoval,
  holdOrganization,
  holdOrganizationDurably,
  removeOrganizationDurably,
} from "../src/implementation/organization-removal.ts";
import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
} from "../src/implementation/organization-removal-schema.ts";
import { makeOrganizationRemovals } from "../src/implementation/organization-removals.ts";

const organization = OrganizationId.make("org_gone");
const hold = { by: "usr_owner", period: "14 days" } as const;

export const withRemovals = <A, E>(
  use: (sql: SqlClient.SqlClient, removals: OrganizationRemovals["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStates;
    yield* sql`create table organization (id text primary key, name text not null, slug text not null)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null,
      "userId" text not null, role text not null)`;
    yield* sql`insert into organization values ('org_gone', 'Gone', 'gone'), ('org_other', 'Other', 'other')`;
    yield* sql`insert into member values ('m1', 'org_gone', 'usr_owner', 'owner'),
      ('m2', 'org_gone', 'usr_admin', 'admin'), ('m3', 'org_other', 'usr_other', 'owner'),
      ('m4', 'org_other', 'usr_owner', 'member')`;
    return yield* use(sql, makeOrganizationRemovals(Effect.succeed(sql)).removals);
  }).pipe(Effect.provide(emptyDatabase()));

export const savedHold = withRemovals((sql, removals) =>
  Effect.gen(function* () {
    const first = yield* removals.hold(organization, hold);
    const again = yield* removals.hold(organization, { by: "usr_other", period: "1 day" });
    const rows = yield* sql`select status, removed_by, finished_at,
      extract(epoch from erase_at - started_at)::float8 / 86400 as days
      from hosted_organization_removal`;
    const erased = yield* Effect.exit(removals.begin(organization, "erase"));
    yield* sql`delete from hosted_organization_removal`;
    const later = yield* removals.hold(organization, hold);
    yield* sql`update hosted_organization_removal set status = 'running'`;
    const whileErased = yield* Effect.exit(removals.hold(organization, hold));
    return {
      rows,
      sameHold: again.instance === first.instance,
      erasesInstead: Exit.isSuccess(erased),
      newRunAfterRestore: later.instance !== first.instance,
      holdsWhileErased: Exit.isSuccess(whileErased),
    };
  }),
);

export const deletionWith = (period: Duration.Input | null, asked: "delete" | "hold") =>
  withRemovals((sql, removals) =>
    Effect.gen(function* () {
      yield* sql`create table executor_webhooks (owner text, status text)`;
      const outcome = yield* Effect.exit(
        asked === "hold" ? holdOrganization : beginOrganizationRemoval,
      ).pipe(
        Effect.provideService(OrganizationHoldPeriod, () => period),
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(GroupDatabase, Effect.succeed(sql)),
            Layer.succeed(OrganizationRemovals, removals),
            Layer.succeed(CurrentUserId, "usr_owner"),
            Layer.succeed(CurrentOrganization, {
              organization,
              owner: organizationOwner(organization),
              role: "owner",
            }),
            Layer.succeed(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(new Request("https://executor.example")),
            ),
            Layer.succeed(
              HostedExecutor,
              Effect.succeed({
                apps: { list: () => Effect.succeed([]) },
                accounts: { list: () => Effect.succeed([]) },
                owners: { check: () => Effect.void },
              } as never),
            ),
          ),
        ),
      );
      return {
        accepted: Exit.isSuccess(outcome),
        rows: yield* sql`select status, removed_by from hosted_organization_removal`,
      };
    }),
  );

export type DuringHold = "nothing" | "restored" | "deleted-again" | "erasing";

export const holdRun = (during: DuringHold) =>
  withRemovals((sql, removals) =>
    Effect.gen(function* () {
      const events: Array<string> = [];
      const { instance } = yield* removals.hold(organization, hold);
      const step: OrganizationRemovalStepRunner = (name, _retries, work) =>
        Effect.andThen(
          Effect.sync(() => void events.push(name)),
          Effect.mapError(work, () => new OrganizationRemovalFailed({ organization, step: name })),
        );
      const wait = Effect.gen(function* () {
        events.push("waited");
        if (during === "erasing")
          yield* sql`update hosted_organization_removal set status = 'erasing'`;
        if (during === "restored" || during === "deleted-again")
          yield* sql`delete from hosted_organization_removal`;
        if (during === "deleted-again") yield* removals.hold(organization, hold);
      }).pipe(Effect.orDie);
      const cancelAgain = ({ onlyIf }: { readonly onlyIf: Effect.Effect<boolean, unknown> }) =>
        Effect.map(onlyIf, (still) => void events.push(still ? "cancelled again" : "left alone"));
      yield* holdOrganizationDurably(organization, instance, { wait, step, cancelAgain }).pipe(
        Effect.provideService(OrganizationEmails, {
          start: (_organization, deletion) =>
            deletion === instance ? Effect.die("unavailable") : Effect.void,
        }),
        Effect.provideService(OrganizationRemovals, removals),
        Effect.provideService(OrganizationBilling, {
          cancel: (_organization, options) =>
            Effect.map(
              options?.onlyIf ?? Effect.succeed(true),
              (still) => void events.push(still ? "cancelled" : "left alone"),
            ),
        }),
      );
      return events;
    }),
  );

export const eraseWhileHeld = (returns: boolean) =>
  withRemovals((sql, removals) =>
    Effect.gen(function* () {
      const reached: Array<string> = [];
      yield* removals.hold(organization, hold);
      const steps: OrganizationRemovalStepRunner = (name, _retries, work) => {
        const attempt = Effect.andThen(
          Effect.sync(() => void reached.push(name)),
          work,
        );
        return attempt.pipe(
          Effect.catch(() =>
            Effect.andThen(
              returns ? sql`delete from hosted_organization_removal` : Effect.void,
              attempt,
            ),
          ),
          Effect.orDie,
        );
      };
      const ended = yield* removeOrganizationDurably(organization, steps).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(HostedExecutor, Effect.succeed({} as never)),
            Layer.succeed(SessionAuthentication, {} as SessionAuthentication["Service"]),
            Layer.succeed(OrganizationIcons, {} as OrganizationIcons["Service"]),
            Layer.succeed(OrganizationRemovals, removals),
            Layer.succeed(OrganizationBilling, {
              cancel: () => Effect.sync(() => void reached.push("billing")),
            }),
          ),
        ),
        Effect.exit,
      );
      return { reached, refused: Exit.isFailure(ended) };
    }),
  );
