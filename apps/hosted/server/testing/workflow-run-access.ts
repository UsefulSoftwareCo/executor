import {
  AccountId,
  AppId,
  OwnerId,
  VersionId,
  WorkflowFailure,
  WorkflowRunId,
  makeExecutorStorage,
  type Executor,
} from "@executor-js/sdk/core";
import { Effect, Layer, Redacted, Tracer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import { database } from "../../../../packages/sdk/src/implementation/database.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { scopedSelection } from "../../../../packages/sdk/src/implementation/selection.ts";
import {
  storedApp,
  storedVersion,
} from "../../../../packages/sdk/src/implementation/stored-apps.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationId } from "../src/contracts/organization.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { resourceAuthorityForApp } from "../src/implementation/resource-policy.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";
import {
  checkWorkflowAccountsAs,
  pinnedWorkflowRun,
  readableWorkflowRuns,
  workflowAccessReads,
  workflowRunVisibleTo,
} from "../src/implementation/workflow-access.ts";

export const people = ["owner", "admin", "creator", "grouped", "plain", "left"] as const;
export type Person = (typeof people)[number];
export const accountKinds = ["own", "other", "left", "shared", "unlinked", "gone"] as const;
export type AccountKind = (typeof accountKinds)[number];

export interface RunShape {
  readonly actor: Person | null;
  readonly scope: "user" | "app";
  readonly version: "first" | "second" | "other-app" | "broken" | "gone";
  readonly user: ReadonlyArray<AccountKind>;
  readonly app: ReadonlyArray<AccountKind>;
  readonly place: "here" | "other-app" | "other-owner" | "gone";
}

const organization = OrganizationId.make("org_here");
const owner = OwnerId.make("organization:org_here");
const elsewhere = OwnerId.make("organization:org_elsewhere");
const app = AppId.make("app_here");
const otherApp = AppId.make("app_other");
const account = (kind: AccountKind) => AccountId.make(`acc_${kind}`);
const versions = {
  first: VersionId.make("dpl_first"),
  second: VersionId.make("dpl_second"),
  "other-app": VersionId.make("dpl_other"),
  broken: VersionId.make("dpl_broken"),
  gone: VersionId.make("dpl_gone"),
};

const refusal = (error: { readonly _tag: string }) =>
  `${error._tag}:${"reason" in error ? String(error.reason) : ""}`;

export const workflowRunHost = (audience: "private" | "groups" | "everyone") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null,
      "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
    yield* migrateGroups;
    yield* migrateResourceAccess;
    yield* migrateOrganizationRemovals;
    yield* migrateAppAccountLinks;
    yield* migratePersonalAccounts;
    yield* sql`insert into organization values ('org_here'), ('org_elsewhere')`;
    for (const person of people) {
      yield* sql`insert into "user" values (${person})`;
      if (person !== "left")
        yield* sql`insert into member values (${`mem_${person}`}, 'org_here', ${person},
          ${person === "owner" || person === "admin" ? person : "member"})`;
    }
    yield* sql`insert into member values ('mem_left_elsewhere', 'org_elsewhere', 'left', 'owner')`;
    yield* sql`insert into hosted_groups (id, organization_id, name)
      values ('grp_team', 'org_here', 'Team')`;
    yield* sql`insert into hosted_group_members values ('grp_team', 'mem_grouped')`;
    yield* sql`insert into executor_providers (id, definition) values ('prv_any', '{}'::json)`;
    const db = database(storage);
    for (const [id, name] of [
      [app, "here"],
      [otherApp, "other"],
    ] as const) {
      yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
        values (${id}, ${`code_${name}`}, ${owner}, ${name}, now(), ${name})`;
      yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${id}, 'org_here', 'creator', ${id === app ? audience : "everyone"})`;
    }
    yield* sql`insert into hosted_app_groups values ('org_here', ${app}, 'grp_team')`;
    const required = (scope: "user" | "app") => ({
      scope,
      provider: "prv_any",
      definition: { name: "Any", auth: { key: { type: "secrets", label: "Key", fields: {} } } },
      cardinality: "many",
    });
    for (const [id, code, slots] of [
      [versions.first, "code_here", { mine: required("user"), team: required("app") }],
      [versions.second, "code_here", { mine: required("app"), team: required("app") }],
      [versions["other-app"], "code_other", { mine: required("user"), team: required("app") }],
    ] as const)
      yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values (${id}, ${code}, ${owner}, 'bld_any',
          ${JSON.stringify({ accounts: slots })}::json, now(), 1)`;
    yield* sql`insert into executor_deployments
      (id, code, owner, build, requirements, created_at, file_count)
      values (${versions.broken}, 'code_here', ${owner}, 'bld_any', '{"accounts": 5}'::json, now(), 1)`;
    for (const kind of accountKinds) {
      if (kind === "gone") continue;
      yield* sql`insert into executor_accounts
        (id, owner, provider, method, label, encrypted_credentials, created_at)
        values (${account(kind)}, ${owner}, 'prv_any', 'key', ${kind}, ''::bytea, now())`;
      const holder = { own: "plain", other: "admin", left: "left", shared: "creator" };
      yield* sql`insert into hosted_account_access (account_id, organization_id, kind, personal_user_id)
        values (${account(kind)}, 'org_here', 'personal', ${kind === "unlinked" ? "creator" : holder[kind]})`;
      if (kind !== "unlinked")
        yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
          values (${app}, 'team', null, ${account(kind)}, 'creator')`;
    }
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
    } as never);

    const save = (shape: RunShape, index: number) =>
      Effect.gen(function* () {
        const id = WorkflowRunId.make(`run_${String(index).padStart(4, "0")}`);
        if (shape.place === "gone") return { id };
        yield* db.create("workflowRuns", {
          id,
          app: shape.place === "other-app" ? otherApp : app,
          owner: shape.place === "other-owner" ? elsewhere : owner,
          actor: shape.actor,
          scope: shape.scope,
          key: id,
          deployment: versions[shape.version],
          name: "tally",
          accounts: { mine: shape.user.map(account), team: shape.app.map(account) },
          status: "complete",
          failure: null,
          encrypted: new Uint8Array(),
          createdAt: new Date(0),
        });
        return { id };
      });

    const pinnedOneByOne = (run: WorkflowRunId) =>
      Effect.gen(function* () {
        const stored = yield* storedApp(db, { app, owner });
        const row = yield* sql`select owner, actor, scope, deployment, accounts
          from executor_workflow_runs where id = ${run} and app = ${app}`.pipe(
          Effect.map((rows) => rows[0]),
        );
        const notFound = new WorkflowFailure({ reason: "not_found", retryable: false });
        if (row === undefined || row["owner"] !== owner) return yield* notFound;
        const version = yield* storedVersion(
          db,
          stored,
          VersionId.make(String(row["deployment"])),
        ).pipe(
          Effect.catchTags({
            VersionNotFound: () => notFound,
            AppNotDeployed: () => notFound,
          }),
        );
        return {
          accounts: scopedSelection(
            version.requirements.accounts,
            row["accounts"] as Readonly<Record<string, ReadonlyArray<AccountId>>>,
            row["scope"] === "app" ? "app" : "user",
          ),
          actor: row["actor"] === null ? null : String(row["actor"]),
        };
      }).pipe(
        Effect.catchTag("AppNotFound", () =>
          Effect.fail(new WorkflowFailure({ reason: "not_found", retryable: false })),
        ),
      );

    const authority = (person: Person) => resourceAuthorityForApp(organization, person, app);
    const outcome = <E extends { readonly _tag: string }, R>(
      work: Effect.Effect<ReadonlyArray<{ readonly id: WorkflowRunId }>, E, R>,
    ) =>
      work.pipe(
        Effect.map((runs) => ({ seen: runs.map(({ id }) => id) as ReadonlyArray<string> })),
        Effect.catch((error) => Effect.succeed({ refused: refusal(error) })),
        Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      );

    const oneByOne = (person: Person, runs: ReadonlyArray<{ readonly id: WorkflowRunId }>) =>
      Effect.gen(function* () {
        const { actor, access } = yield* authority(person);
        if (!access.canUse) return yield* Effect.fail({ _tag: "OrganizationForbidden" as const });
        const pinned = yield* Effect.forEach(runs, (run) => pinnedOneByOne(run.id), {
          concurrency: 8,
        });
        const visible = pinned.filter((saved) => workflowRunVisibleTo(actor, saved));
        const reads = yield* workflowAccessReads(
          app,
          actor,
          visible.map((saved) => saved.accounts),
        );
        const items = yield* Effect.filter(
          runs.flatMap((run, index) => {
            const saved = pinned[index];
            return saved === undefined ? [] : [{ run, saved }];
          }),
          ({ saved }) =>
            workflowRunVisibleTo(actor, saved)
              ? checkWorkflowAccountsAs(owner, actor, reads, saved.accounts).pipe(
                  Effect.as(true),
                  Effect.catchTags({
                    OrganizationForbidden: () => Effect.succeed(false),
                    AccountNotFound: () => Effect.succeed(false),
                  }),
                )
              : Effect.succeed(false),
        );
        return items.map(({ run }) => run);
      }).pipe(outcome);

    const together = (person: Person, runs: ReadonlyArray<{ readonly id: WorkflowRunId }>) =>
      Effect.gen(function* () {
        const { actor, access } = yield* authority(person);
        if (!access.canUse) return yield* Effect.fail({ _tag: "OrganizationForbidden" as const });
        return yield* readableWorkflowRuns(executor, owner, app, actor, runs);
      }).pipe(outcome);

    const counted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        let statements = 0;
        const value = yield* work.pipe(
          Effect.withTracer(
            Tracer.make({
              span: (options) => {
                if (options.kind === "client") statements += 1;
                return new Tracer.NativeSpan(options);
              },
            }),
          ),
        );
        return { value, statements };
      });

    return {
      save,
      oneByOne,
      together,
      counted,
      single: (run: WorkflowRunId) => Effect.exit(pinnedWorkflowRun(executor, owner, app, run)),
      pinnedByAnyOwner: (runs: ReadonlyArray<{ readonly id: WorkflowRunId }>) =>
        executor.apps.pinnedWorkflowRuns({ app, runs: runs.map(({ id }) => id) }),
      singleBefore: (run: WorkflowRunId) => Effect.exit(pinnedOneByOne(run)),
      refusals: (runs: ReadonlyArray<{ readonly id: WorkflowRunId }>) =>
        Effect.forEach(runs, ({ id }) =>
          pinnedOneByOne(id).pipe(
            Effect.as(undefined),
            Effect.catch((error) => Effect.succeed(refusal(error))),
          ),
        ).pipe(Effect.map((found) => new Set(found.filter((refused) => refused !== undefined)))),
      removeMember: (person: Person) => sql`delete from member where "userId" = ${person}`,
      removeAccount: (kind: AccountKind) =>
        sql`delete from executor_accounts where id = ${account(kind)}`,
      shareWithEveryone: sql`update hosted_app_access set audience = 'everyone' where id = ${app}`,
      removeApp: sql`delete from executor_apps where id = ${app}`,
    };
  });

export const workflowRunDatabase = Layer.mergeAll(
  pgliteLayer(),
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto,
);
