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
  makeAccountEvents,
  makeDoorbell,
  recordEvent,
  ringOverdue,
} from "../src/node/account-events.ts";
import type { AppDescription } from "../../apps-next/src/contract.ts";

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

const forked: Array<Promise<unknown>> = [];
const doorbell = makeDoorbell((work) => void forked.push(Effect.runPromise(work)));
const settled = Effect.promise(async () => {
  while (forked.length > 0) await Promise.all(forked.splice(0));
});

const wakes: Array<{ readonly app: string; readonly answered: boolean }> = [];
let failNext = 1;

const program = Effect.gen(function* () {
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
  yield* doorbell.connect(
    (app) =>
      Effect.suspend(() => {
        const answered = failNext === 0;
        if (!answered) failNext -= 1;
        wakes.push({ app, answered });
        return answered ? Effect.void : Effect.fail("The app host did not answer the ring");
      }),
    sql,
  );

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

  const lost = yield* deployed("org_lost");
  yield* links.linkExisting({
    app: { id: lost.app.id, owner: lost.app.owner },
    requirement: "ledger",
    account: lost.account,
    subject: "user_lost",
  });
  yield* settled;
  const lostEvent = String(
    (yield* sql`select id from apps_host_account_events where app = ${lost.app.id}`)[0]?.["id"],
  );
  const afterLostRing = {
    wakes: wakes.map((wake) => ({ ...wake, app: wake.app === lost.app.id ? "lost" : "other" })),
    state: (yield* sql`select state, attempts from apps_host_account_events
      where id = ${lostEvent}`)[0],
    waitingBeforeOverdue: (yield* events.failures(lost.app.id)).length,
  };

  const inFlight = yield* deployed("org_in_flight");
  const inFlightEvent = yield* recordEvent(sql, {
    app: inFlight.app.id,
    kind: "linked",
    cause: "link",
    name: "ledger",
    owner: { kind: "user", userId: "user_in_flight" },
    account: inFlight.account,
  });
  yield* sql`update apps_host_account_events set next_at = now() - interval '1 minute'
    where id in (${lostEvent}, ${inFlightEvent})`;
  yield* sql`update apps_host_account_events set delivering_since = now()
    where id = ${inFlightEvent}`;

  const waiting = yield* events.failures(lost.app.id);
  const inFlightListed = (yield* events.failures(inFlight.app.id)).length;
  const wakesBeforeSweep = wakes.length;
  const ringed = yield* ringOverdue(sql, doorbell);
  yield* settled;
  const sweptWakes = wakes.slice(wakesBeforeSweep).map((wake) => ({
    app: wake.app === lost.app.id ? "lost" : wake.app === inFlight.app.id ? "inFlight" : "other",
    answered: wake.answered,
  }));
  const due = yield* events.due(lost.app.id);
  const started = yield* events.start(lost.app.id, lostEvent);
  yield* events.result(
    lost.app.id,
    lostEvent,
    { ok: true } as never,
    started.deliver ? started.claim : "",
  );
  const delivered = (yield* sql`select state, attempts from apps_host_account_events
    where id = ${lostEvent}`)[0];
  const wakesBeforeQuiet = wakes.length;
  const quiet = yield* ringOverdue(sql, doorbell);
  yield* settled;

  return {
    afterLostRing,
    waiting: waiting.map((row) => ({
      id: row["id"] === lostEvent,
      state: row["state"],
      attempts: row["attempts"],
      error: row["last_error"],
      lastAttemptAt: row["last_attempt_at"],
    })),
    inFlightListed,
    ringed: ringed.map((app) => (app === lost.app.id ? "lost" : "other")),
    sweptWakes,
    dueHoldsLost: due.events.map((event) => event.id).includes(lostEvent),
    started,
    delivered,
    afterDelivery: {
      ringed: quiet.map((app) => (app === inFlight.app.id ? "inFlight" : "other")),
      wakes: wakes.length - wakesBeforeQuiet,
      listed: (yield* events.failures(lost.app.id)).length,
    },
  };
}).pipe(Effect.provideService(CurrentActor, "user_lost" as never));

Effect.runPromise(
  Effect.scoped(program).pipe(
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
    Effect.timeout("90 seconds"),
  ) as never,
).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 4000));
    process.exit(1);
  },
);
