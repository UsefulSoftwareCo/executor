import { fullAuthority } from "@executor-js/authorization";
import {
  AccountId,
  AppId,
  OwnerId,
  StorageError,
  VersionId,
  makeExecutorStorage,
  type Executor,
} from "@executor-js/sdk/core";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Redacted, Result } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { CurrentPolicy } from "../src/contracts/authorization.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  CurrentOrganization,
  OrganizationForbidden,
  OrganizationId,
} from "../src/contracts/organization.ts";
import { pinnedActiveVersion } from "../src/implementation/access.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { appAccountReads, callerAccounts } from "../src/implementation/app-accounts.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import {
  resourceAuthorityForApp,
  resourceAuthorityForLinks,
} from "../src/implementation/resource-policy.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";
import { listTools } from "../src/implementation/tools.ts";

export const people = ["member", "admin", "left"] as const;
export type Person = (typeof people)[number];
export const appKinds = [
  "everyone's",
  "own",
  "private",
  "group's",
  "other group's",
  "undeployed",
  "another owner's",
  "unlisted",
  "missing",
] as const;
export type AppKind = (typeof appKinds)[number];
export const readNames = ["app", "access"] as const;
export type ReadName = (typeof readNames)[number];
export type Fault = "none" | "fails" | "breaks";
export interface Listing {
  readonly person: Person;
  readonly kind: AppKind;
  readonly accounts: boolean;
  readonly first: ReadName;
  readonly faults: Readonly<Record<ReadName, Fault>>;
}

const organization = OrganizationId.make("org_here");
const owner = OwnerId.make("organization:org_here");
const elsewhere = OwnerId.make("organization:org_elsewhere");
export const appId = ({ kind, accounts }: Pick<Listing, "kind" | "accounts">) =>
  AppId.make(`app_${appKinds.indexOf(kind)}_${accounts ? "accounts" : "plain"}`);
const definition = { name: "Any", auth: { key: { type: "secrets", label: "Key", fields: {} } } };

interface Answer {
  readonly answered?: unknown;
  readonly refused?: { readonly _tag: string };
  readonly broke?: string;
  readonly stopped?: true;
}
const answerOf = <A, E>(exit: Exit.Exit<A, E>): Answer => {
  if (Exit.isSuccess(exit)) return { answered: exit.value };
  const failed = exit.cause.reasons.find(Cause.isFailReason);
  if (failed !== undefined) return { refused: JSON.parse(JSON.stringify(failed.error)) };
  const broke = exit.cause.reasons.find(Cause.isDieReason);
  return broke === undefined ? { stopped: true } : { broke: String(broke.defect) };
};
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

const makeHost = Effect.gen(function* () {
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
  yield* sql`insert into "user" values ('member'), ('admin'), ('left'), ('creator')`;
  yield* sql`insert into member values ('mem_member', 'org_here', 'member', 'member'),
    ('mem_admin', 'org_here', 'admin', 'admin'), ('mem_creator', 'org_here', 'creator', 'member'),
    ('mem_left', 'org_elsewhere', 'left', 'owner')`;
  yield* sql`insert into hosted_groups (id, organization_id, name)
    values ('grp_mine', 'org_here', 'Mine'), ('grp_other', 'org_here', 'Other')`;
  yield* sql`insert into hosted_group_members values ('grp_mine', 'mem_member')`;
  yield* sql`insert into executor_providers (id, definition)
    values ('prv_any', ${JSON.stringify(definition)}::json)`;
  for (const person of people) {
    yield* sql`insert into executor_accounts
      (id, owner, provider, method, label, encrypted_credentials, created_at)
      values (${`acc_${person}`}, ${owner}, 'prv_any', 'key', ${person}, ''::bytea, now())`;
    yield* sql`insert into hosted_account_access (account_id, organization_id, kind, personal_user_id)
      values (${`acc_${person}`}, 'org_here', 'personal', ${person})`;
  }
  for (const kind of appKinds)
    for (const accounts of [true, false]) {
      if (kind === "missing") continue;
      const id = appId({ kind, accounts });
      const holder = kind === "another owner's" ? elsewhere : owner;
      const version = VersionId.make(`dpl_${id}`);
      const slots = accounts
        ? { mine: { scope: "user", provider: "prv_any", definition, cardinality: "one" } }
        : {};
      yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values (${version}, ${`code_${id}`}, ${holder}, 'bld_any',
          ${JSON.stringify({ accounts: slots })}::json, now(), 1)`;
      yield* sql`insert into executor_apps
        (id, code, owner, name, slug, active_deployment, created_at)
        values (${id}, ${`code_${id}`}, ${holder}, ${id}, ${id.replaceAll("_", "-")},
          ${kind === "undeployed" ? null : version}, now())`;
      if (kind !== "unlisted")
        yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
          values (${id}, ${kind === "another owner's" ? "org_elsewhere" : organization},
            ${kind === "own" ? "member" : "creator"},
            ${kind === "own" || kind === "private" ? "private" : kind.includes("group") ? "groups" : "everyone"})`;
      if (kind.includes("group"))
        yield* sql`insert into hosted_app_groups
          values ('org_here', ${id}, ${kind === "group's" ? "grp_mine" : "grp_other"})`;
      if (accounts)
        for (const person of people)
          yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
            values (${id}, 'mine', ${person}, ${AccountId.make(`acc_${person}`)}, ${person})`;
    }
  const executor: Executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter({} as never),
  } as never);

  const tools = {
    ...executor.tools,
    list: ({ version, accounts }: Parameters<Executor["tools"]["list"]>[0]) =>
      Effect.succeed({ items: [], routers: [], version, accounts }),
  } as unknown as Executor["tools"];
  const callerOf = (person: Person, served: Executor, client: SqlClient.SqlClient) =>
    Context.make(HostedExecutor, Effect.succeed(served)).pipe(
      Context.add(GroupDatabase, Effect.succeed(client)),
      Context.add(CurrentOrganization, { organization, owner, role: "member" as const }),
      Context.add(CurrentPolicy, fullAuthority),
      Context.add(CurrentUserId, person),
    );
  const reading = (
    faults: Listing["faults"],
    around: <A, E>(read: ReadName, work: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  ) => {
    const statements: Array<string> = [];
    const served: Executor = {
      ...executor,
      tools,
      apps: {
        ...executor.apps,
        get: (input) =>
          around(
            "app",
            faults.app === "none"
              ? executor.apps.get(input)
              : faults.app === "fails"
                ? Effect.fail(new StorageError())
                : Effect.die(new Error("the app read broke")),
          ),
      },
    };
    const client = new Proxy(sql, {
      apply: (_, __, [text, ...values]: [TemplateStringsArray, ...ReadonlyArray<unknown>]) => {
        const statement = Reflect.apply(sql, undefined, [text, ...values]);
        if (!text[0]?.startsWith("select ")) return statement;
        statements.push(text.join("?"));
        return around(
          "access",
          faults.access === "none"
            ? statement
            : faults.access === "fails"
              ? sql`select 1 from no_such_table`
              : Effect.die(new Error("the access read broke")),
        );
      },
    });
    return { served, client, statements };
  };

  const list = ({ person, faults, first, ...app }: Listing, leave = false) =>
    Effect.gen(function* () {
      const started = new Set<ReadName>();
      const running = new Set<ReadName>();
      const gates = {
        app: { release: Deferred.makeUnsafe<void>(), ended: Deferred.makeUnsafe<void>() },
        access: { release: Deferred.makeUnsafe<void>(), ended: Deferred.makeUnsafe<void>() },
      };
      const { served, client, statements } = reading(faults, (read, work) =>
        Effect.suspend(() => {
          started.add(read);
          running.add(read);
          return Effect.andThen(Deferred.await(gates[read].release), work);
        }).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              running.delete(read);
              return Deferred.succeed(gates[read].ended, undefined);
            }),
          ),
        ),
      );
      const listing = yield* listTools({ app: appId(app) }).pipe(
        Effect.exit,
        Effect.map((exit) => ({ answer: answerOf(exit), left: [...running] })),
        Effect.provideContext(callerOf(person, served, client)),
        Effect.forkChild,
      );
      yield* settle;
      const together = [...started].toSorted();
      if (leave) {
        yield* Fiber.interrupt(listing);
        const answer: Answer = { stopped: true };
        return { together, statements, answer, left: [...running] };
      }
      for (const read of [first, ...readNames.filter((name) => name !== first)]) {
        yield* Deferred.succeed(gates[read].release, undefined);
        if (started.has(read)) yield* Deferred.await(gates[read].ended);
        yield* settle;
      }
      return { together, statements, ...(yield* Fiber.join(listing)) };
    });

  const inTurn = ({ person, faults, ...listed }: Omit<Listing, "first">) => {
    const app = appId(listed);
    const { served, client } = reading(faults, (_, work) => work);
    return Effect.gen(function* () {
      const current = yield* Effect.result(served.apps.get({ owner, app }));
      const { access, accounts } =
        Result.isSuccess(current) && Object.keys(current.success.requirements.accounts).length === 0
          ? yield* Effect.map(resourceAuthorityForApp(organization, person, app), (checked) => ({
              access: checked.access,
              accounts: appAccountReads(client, { subject: person, app }),
            }))
          : yield* resourceAuthorityForLinks(organization, person, app);
      if (!access.canUse) return yield* new OrganizationForbidden();
      const found = yield* Effect.fromResult(current);
      const selected = yield* pinnedActiveVersion(
        { app: found, accounts: yield* callerAccounts(found, accounts) },
        undefined,
      );
      return { items: [], routers: [], ...selected };
    }).pipe(
      Effect.provideContext(callerOf(person, served, client)),
      Effect.exit,
      Effect.map(answerOf),
    );
  };

  return { list, inTurn };
});

const services = Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto);
export const accessHost = Effect.flatMap(Layer.build(services), (context) =>
  Effect.provideContext(makeHost, context),
);
