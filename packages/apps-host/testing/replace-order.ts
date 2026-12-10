import { Effect, Layer, Redacted, Result, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import {
  CurrentActor,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type AppId,
  type OwnerId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRegistry, memoryRepositories } from "@executor-js/sdk/testing";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { makeNewFormatAccounts } from "../src/node/accounts.ts";
import { makeAccountEvents, makeDoorbell } from "../src/node/account-events.ts";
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

const members = Array.from({ length: 16 }, (_, index) => `user_${index + 1}`);
const rounds = 4;
const owner = "org_replace";

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  yield* migrateAppsHost.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const doorbell = makeDoorbell(() => undefined);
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

  const app = yield* executor.apps.create({
    owner: owner as OwnerId,
    name: "Ledger replace",
    files: [
      { path: "index.ts", content: "export default {}" },
      {
        path: "package.json",
        content: JSON.stringify({ type: "module", dependencies: { apps: "2.0.0" } }),
      },
    ],
  } as never);
  yield* sql`insert into apps_host_deployments
    (id, app, owner, build, description, tools, skills, status)
    values ('dpl_replace', ${app.id}, ${owner}, 'bld_replace',
      ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'active')`;
  yield* sql`insert into apps_host_active (app, deployment) values (${app.id}, 'dpl_replace')`;
  const requirement = yield* links.requirement({ id: app.id, owner: app.owner }, "ledger");
  if (requirement === undefined || requirement === null)
    return yield* Effect.die(new Error("no requirement"));
  const labels = new Map<string, string>();
  const account = (label: string) =>
    Effect.map(
      executor.managedAccounts.add({
        owner: owner as OwnerId,
        provider: requirement.provider,
        method: "key",
        label,
        fields: Redacted.make({ api_key: label }),
      } as never),
      (added: { readonly id: string }) => {
        labels.set(added.id, label);
        return added.id;
      },
    );
  const target = { id: app.id as AppId, owner: app.owner as OwnerId };

  const delivered: Array<{ kind: string; user: string; label: string }> = [];
  const deliverAll = Effect.gen(function* () {
    for (let page = 0; page < 100; page++) {
      const due = yield* events.due(app.id);
      if (due.events.length === 0) return;
      for (const event of due.events) {
        const started = yield* events.start(app.id, event.id);
        if (!started.deliver) continue;
        delivered.push({
          kind: event.kind,
          user: event.account.owner.kind === "user" ? event.account.owner.userId : "app",
          label: labels.get(event.account.accountId ?? "") ?? "unknown",
        });
        yield* events.result(app.id, event.id, { ok: true } as never, started.claim);
      }
    }
  });

  for (const member of members)
    yield* links.linkExisting({
      app: target,
      requirement: "ledger",
      account: yield* account(`${member} round 0`),
      subject: member,
    });
  yield* deliverAll;

  const reversed: Array<string> = [];
  for (let round = 1; round <= rounds; round++) {
    const start = delivered.length;
    for (const member of members)
      yield* links.linkExisting({
        app: target,
        requirement: "ledger",
        account: yield* account(`${member} round ${round}`),
        subject: member,
      });
    yield* deliverAll;
    const seen = delivered.slice(start);
    for (const member of members) {
      const unlinked = seen.findIndex(
        (row) =>
          row.kind === "unlinking" &&
          row.user === member &&
          row.label === `${member} round ${round - 1}`,
      );
      const linked = seen.findIndex(
        (row) =>
          row.kind === "linked" && row.user === member && row.label === `${member} round ${round}`,
      );
      if (unlinked === -1 || linked === -1 || linked < unlinked)
        reversed.push(`${member} round ${round}: unlink at ${unlinked}, link at ${linked}`);
    }
  }
  const remaining = yield* sql`select a.label from apps_host_account_links l
    join executor_accounts a on a.id = l.account where l.app = ${app.id} order by a.label`;
  return {
    replacements: members.length * rounds,
    reversed,
    linked: remaining.map((row) => String(row["label"])),
  };
}).pipe(Effect.provideService(CurrentActor, "user_1" as never));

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
