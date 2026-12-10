import { Effect, Layer, Redacted, Result, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import {
  CurrentActor,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type OwnerId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRegistry, memoryRepositories } from "@executor-js/sdk/testing";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { makeNewFormatAccounts } from "../src/node/accounts.ts";
import {
  beginUnlink,
  departedCredentialWithheld,
  type EventStart,
  makeAccountEvents,
  makeDoorbell,
} from "../src/node/account-events.ts";
import { subrequestBudgetReason } from "../src/contracts/limits.ts";
import type { AccountEventResult, AppDescription } from "../../apps-next/src/contract.ts";

const provider = {
  name: "Ledger",
  auth: {
    key: {
      type: "secrets",
      label: "API key",
      fields: {
        type: "object",
        properties: { api_key: { type: "string" } },
        required: ["api_key"],
      },
    },
  },
} as const;

const description: AppDescription = {
  contractVersion: 1,
  appsVersion: "2.0.0",
  effectVersion: "4.1.4",
  mcp: null,
  accounts: [{ name: "ledger", owner: "user", provider: provider as never }],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
} as never;

const transport = {
  name: "runtime.stub",
  loadBuild: () => Effect.die(new Error("The stub runtime keeps no builds")),
  build: () => Effect.die(new Error("The stub runtime builds nothing")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs nothing")),
};

const doorbell = makeDoorbell((work) => void Effect.runPromise(work));

const FIRST_RETRY_MS = 10_000;

export const unlinkOutOfRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  yield* migrateAppsHost.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const links = yield* makeNewFormatAccounts({
    sql,
    doorbell,
    subject: Effect.succeed("unused"),
    authorize: () => Effect.void,
  });
  const runtime = yield* appRuntime(transport as never);
  const executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime as never),
    registry: memoryRegistry(),
    hooks: {
      userLinks: () => Effect.succeed([]),
      appLinks: () => Effect.succeed([]),
      sourceActorLost: () => Effect.void,
      appResolving: () => Effect.succeed(new Set()),
      appsResolving: (_owner: unknown, apps: ReadonlyArray<unknown>) =>
        Effect.succeed(apps.map(() => Result.succeed(new Set()))),
      removalResolving: () => Effect.succeed(new Set()),
      accountsResolving: () => Effect.succeed(new Set()),
      connectionCompleting: () => Effect.void,
      appCreated: () => Effect.void,
      appRemoving: () => Effect.void,
      appAccountConnected: () => Effect.void,
      accountCreated: () => Effect.void,
      accountRemoving: () => Effect.void,
      newFormatAccounts: links,
    },
  } as never);
  const events = makeAccountEvents({ sql, recordProfile: () => Effect.void });
  const elapse = (id: string, ms: number) =>
    sql`update apps_host_account_events
      set created_at = created_at - ${`${ms} milliseconds`}::interval,
        next_at = next_at - ${`${ms} milliseconds`}::interval
      where id = ${id}`;
  const recorded = (app: string, id: string, outcome: AccountEventResult, started: EventStart) =>
    started.deliver
      ? events.result(app, id, outcome, started.claim)
      : Effect.succeed({ next: null });
  yield* doorbell.connect(() => Effect.void, sql);

  const files = [
    { path: "index.ts", content: "export default {}" },
    {
      path: "package.json",
      content: JSON.stringify({ type: "module", dependencies: { apps: "2.0.0" } }),
    },
  ];
  const deployed = (owner: string) =>
    Effect.gen(function* () {
      const app = yield* executor.apps.create({
        owner: owner as OwnerId,
        name: `Ledger ${owner}`,
        files,
      } as never);
      const deployment = `dpl_${owner}`;
      yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, tools, skills, status)
        values (${deployment}, ${app.id}, ${owner}, ${`bld_${owner}`},
          ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'active')`;
      yield* sql`insert into apps_host_active (app, deployment) values (${app.id}, ${deployment})`;
      const requirement = yield* links.requirement({ id: app.id, owner: app.owner }, "ledger");
      if (requirement === undefined || requirement === null)
        return yield* Effect.die(new Error("no requirement"));
      const account = yield* executor.managedAccounts.add({
        owner: owner as OwnerId,
        provider: requirement.provider,
        method: "key",
        label: `${owner} member`,
        fields: Redacted.make({ api_key: `${owner}-key` }),
      } as never);
      return { app, account: account.id };
    });

  const linked = yield* deployed("org_unlink");
  const app = linked.app.id;
  yield* links.linkExisting({
    app: { id: app, owner: linked.app.owner },
    requirement: "ledger",
    account: linked.account,
    subject: "user_unlink",
  });
  const event = yield* beginUnlink(sql, {
    app,
    name: "ledger",
    owner: { kind: "user", userId: "user_unlink" },
    account: linked.account,
    cause: "unlink",
  });
  if (event === undefined) return yield* Effect.die(new Error("the link was not unlinking"));
  const read = Effect.gen(function* () {
    const row = (yield* sql`select state, attempts, delivering_since, next_at > now() as later
      from apps_host_account_events where id = ${event}`)[0];
    const kept = yield* sql`select state from apps_host_account_links
      where app = ${app} and account = ${linked.account}`;
    return {
      state: row?.["state"],
      attempts: Number(row?.["attempts"]),
      delivering: row?.["delivering_since"] !== null,
      later: row?.["later"],
      link: kept.map((link) => link["state"]),
    };
  });
  const first = yield* events.start(app, event);
  const refused = yield* recorded(
    app,
    event,
    {
      ok: false,
      error: {
        reason: subrequestBudgetReason,
        message: "The hook could not finish: its copy of the app ran out of outbound requests.",
      },
    },
    first,
  );
  const afterRefusal = yield* read;
  const dueAtOnce = (yield* events.due(app)).events.map((due) => due.id).includes(event);
  yield* elapse(event, FIRST_RETRY_MS);
  const dueLater = (yield* events.due(app)).events.map((due) => due.id).includes(event);
  const second = yield* events.start(app, event);
  yield* recorded(app, event, { ok: true }, second);
  const afterDelivery = yield* read;

  const departed = yield* deployed("org_departed");
  yield* links.linkExisting({
    app: { id: departed.app.id, owner: departed.app.owner },
    requirement: "ledger",
    account: departed.account,
    subject: "user_unlink",
  });
  const withheldEvent = yield* beginUnlink(sql, {
    app: departed.app.id,
    name: "ledger",
    owner: { kind: "user", userId: "user_unlink" },
    account: departed.account,
    cause: "unlink",
  });
  if (withheldEvent === undefined)
    return yield* Effect.die(new Error("the departed link was not unlinking"));
  yield* sql`update apps_host_account_events set last_error = ${departedCredentialWithheld}
    where id = ${withheldEvent}`;
  const lastError = Effect.map(
    sql`select state, last_error from apps_host_account_events where id = ${withheldEvent}`,
    (rows) => ({
      state: rows[0]?.["state"],
      withheldNoted: rows[0]?.["last_error"] === departedCredentialWithheld,
    }),
  );
  const withheldFirst = yield* events.start(departed.app.id, withheldEvent);
  yield* recorded(
    departed.app.id,
    withheldEvent,
    { ok: false, error: { reason: subrequestBudgetReason, message: "The hook was cut off." } },
    withheldFirst,
  );
  const withheldAfterRefusal = yield* lastError;
  yield* elapse(withheldEvent, FIRST_RETRY_MS);
  const withheldSecond = yield* events.start(departed.app.id, withheldEvent);
  yield* recorded(departed.app.id, withheldEvent, { ok: true }, withheldSecond);
  const givingUp = yield* deployed("org_give_up");
  yield* links.linkExisting({
    app: { id: givingUp.app.id, owner: givingUp.app.owner },
    requirement: "ledger",
    account: givingUp.account,
    subject: "user_unlink",
  });
  const exhausted = yield* beginUnlink(sql, {
    app: givingUp.app.id,
    name: "ledger",
    owner: { kind: "user", userId: "user_unlink" },
    account: givingUp.account,
    cause: "unlink",
  });
  if (exhausted === undefined)
    return yield* Effect.die(new Error("the giving-up link was not unlinking"));
  const budgetResult = {
    ok: false,
    error: { reason: subrequestBudgetReason, message: "The hook was cut off." },
  } as const;
  const givingUpRead = Effect.gen(function* () {
    const row = (yield* sql`select state, attempts from apps_host_account_events
      where id = ${exhausted}`)[0];
    const kept = yield* sql`select state from apps_host_account_links
      where app = ${givingUp.app.id} and account = ${givingUp.account}`;
    return {
      state: row?.["state"],
      attempts: Number(row?.["attempts"]),
      link: kept.map((link) => link["state"]),
    };
  });
  const isDue = Effect.map(events.due(givingUp.app.id), (due) =>
    due.events.map((each) => each.id).includes(exhausted),
  );
  const rounds: Array<{
    readonly dueBefore: boolean;
    readonly state: unknown;
    readonly attempts: number;
    readonly link: ReadonlyArray<unknown>;
    readonly dueEarly: boolean;
    readonly next: number | null;
  }> = [];
  let dueBefore = yield* isDue;
  for (let round = 0; round < 6 && dueBefore; round++) {
    const started = yield* events.start(givingUp.app.id, exhausted);
    const answered = yield* recorded(givingUp.app.id, exhausted, budgetResult, started);
    const after = yield* givingUpRead;
    const left = (yield* sql`select floor(extract(epoch from (next_at - now())) * 1000) as ms
      from apps_host_account_events where id = ${exhausted}`)[0]?.["ms"];
    const waitMs = Number(left);
    const dueEarly = after.state === "pending" && (yield* isDue);
    if (after.state === "pending") yield* elapse(exhausted, waitMs + 1);
    rounds.push({ dueBefore, ...after, dueEarly, next: answered.next });
    dueBefore = after.state === "pending" && (yield* isDue);
  }
  const gaveUpWith = (yield* sql`select last_error from apps_host_account_events
    where id = ${exhausted}`)[0]?.["last_error"];
  return {
    rounds,
    gaveUpWith: String(gaveUpWith),
    first,
    refusedNext: refused.next !== null,
    afterRefusal,
    dueAtOnce,
    dueLater,
    second,
    afterDelivery,
    withheldAfterRefusal,
    withheldAfterDelivery: yield* lastError,
  };
}).pipe(
  Effect.provideService(CurrentActor, "user_unlink" as never),
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  ),
);
