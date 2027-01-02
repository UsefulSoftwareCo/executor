import { CurrentActor, WorkflowRunId, type WorkflowDriver } from "@executor-js/sdk/core";
import type { WorkflowExecution } from "apps/contracts";
import { Effect, Fiber, Redacted, Result } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { database } from "../../../../packages/sdk/src/implementation/database.ts";
import { hostCrypto } from "../../../../packages/sdk/src/implementation/host-crypto.ts";
import { makeOAuth } from "../../../../packages/sdk/src/implementation/oauth.ts";
import { makeWorkflowRuns } from "../../../../packages/sdk/src/implementation/workflows.ts";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";

const tries = 3;

const runsOfAMember = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* openBackgroundStorage;
  const apps = yield* backgroundApps({ owner: "organization:org_here", storage });
  yield* sql`create table organization (id text primary key)`;
  yield* sql`create table "user" (id text primary key)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* migrateAppAccountLinks;
  yield* migratePersonalAccounts;
  yield* sql`insert into organization values ('org_here')`;
  yield* sql`insert into "user" values ('ada'), ('bob')`;
  yield* sql`insert into member values ('mem_ada', 'org_here', 'ada', 'member'),
    ('mem_bob', 'org_here', 'bob', 'owner')`;
  yield* sql`insert into hosted_groups (id, organization_id, name)
    values ('grp_team', 'org_here', 'Team')`;
  yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
    values (${backgroundApp}, 'org_here', 'bob', 'groups')`;
  yield* sql`insert into hosted_app_groups values ('org_here', ${backgroundApp}, 'grp_team')`;
  const join = sql`insert into hosted_group_members values ('grp_team', 'mem_ada')`;
  const leave = sql`delete from hosted_group_members`;
  yield* apps.connect("desk");
  yield* sql`insert into hosted_account_access (account_id, organization_id, kind, personal_user_id)
    values (${accountOf("desk")}, 'org_here', 'personal', 'ada')`;

  const lifecycle = yield* hostedResourceLifecycle;
  yield* lifecycle.attach(apps.executor);
  const db = database(storage);
  const credentials = yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto);
  const crypto = yield* hostCrypto;
  const encryptedCredentials = yield* credentials.encrypt(accountOf("desk"), Redacted.make({}));
  yield* db.updateMany("accounts", {
    where: (b) => b("id", "=", accountOf("desk")),
    set: { encryptedCredentials },
  });
  const oauth = makeOAuth(db, credentials, crypto, undefined, lifecycle.hooks, undefined);
  let done: Array<string> = [];
  let reads = 0;
  const { runs, host } = makeWorkflowRuns(
    storage,
    {
      workflow: ({
        command,
        workflow,
      }: {
        readonly command: { readonly operation: string; readonly input: unknown };
        readonly workflow: WorkflowExecution;
      }) => {
        const step = (name: string) =>
          workflow.driver.do(name, { retries: { limit: tries - 1, delay: 1 } }, () =>
            workflow
              .resolve()
              .pipe(Effect.andThen(Effect.sync(() => void done.push(name))), Effect.as(name)),
          );
        return command.operation === "workflow-run"
          ? step("fetch").pipe(Effect.andThen(leave), Effect.andThen(step("send")))
          : Effect.succeed(command.input);
      },
    } as never,
    (...selection) =>
      Effect.suspend(() => {
        reads += 1;
        return oauth.resolveSelected(...selection);
      }),
    credentials,
    crypto,
    { hostApi: () => undefined } as never,
    {
      start: () => Effect.void,
      status: () => Effect.succeed({ status: "running" }),
      terminate: () => Effect.void,
    },
  );
  const engine = {
    do: (_name, _options, work) =>
      Effect.suspend(work).pipe(
        Effect.retry({ times: tries - 1, while: (error) => error.retryable }),
      ),
    sleep: () => Effect.void,
    sleepUntil: () => Effect.void,
  } as WorkflowDriver;
  return (input: { readonly leaves: "before it opens" | "between its steps"; account: boolean }) =>
    Effect.gen(function* () {
      yield* leave;
      yield* join;
      const run = yield* runs
        .start({
          app: backgroundApp,
          accounts: { app: { team: [] }, user: { own: input.account ? [accountOf("desk")] : [] } },
          workflow: "nightly",
          input: {},
          key: `${input.leaves} ${input.account}`,
        })
        .pipe(Effect.provideService(CurrentActor, "ada"));
      if (input.leaves === "before it opens") yield* leave;
      done = [];
      reads = 0;
      const executing = yield* host
        .execute(WorkflowRunId.make(run.id), engine)
        .pipe(Effect.result, Effect.forkChild);
      while (executing.pollUnsafe() === undefined) {
        yield* TestClock.withLive(Effect.sleep("2 millis"));
        yield* TestClock.adjust("1 second");
      }
      const result = yield* Fiber.join(executing);
      const saved = yield* db.findFirst("workflowRuns", { where: (b) => b("id", "=", run.id) });
      return {
        ok: Result.isSuccess(result),
        status: saved?.status,
        failure: saved?.failure,
        done,
        reads,
      };
    });
});

type RunOfAMember = Effect.Success<typeof runsOfAMember>;

export const withRunsOfAMember = <A, E, R>(use: (run: RunOfAMember) => Effect.Effect<A, E, R>) =>
  runsOfAMember.pipe(Effect.flatMap(use), Effect.provide(backgroundDatabase));
