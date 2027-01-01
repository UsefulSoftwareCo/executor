import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Effect, Fiber, FileSystem } from "effect";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { withoutAccountsRoute } from "../src/node/capabilities.ts";
import { startAppsHost } from "../src/node/host-process.ts";
import type { Invocation } from "../src/worker/records.ts";

const app = "app_stopped_deploy";
const build = "bld_stopped_deploy";
const deployIsDeadAfterMs = 3_500;

const appModule = (observer: string) => `
import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async describe() {
    return {
      contractVersion: 2, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null, accounts: [],
      settings: [], scheduledJobs: [], unknownReason: null, startFailure: null, publicPaths: [],
      http: { firstResponseMs: null },
    };
  }
  async build() {
    return this.env.EXECUTOR_APP_BUILD ?? null;
  }
  async migrate(db) {
    await db.exec({ sql: "CREATE TABLE moved (id INTEGER PRIMARY KEY)" });
    await fetch(${JSON.stringify(observer)});
  }
}
`;

const neverAnswering = (reached: Deferred.Deferred<void>) =>
  Effect.map(
    Effect.acquireRelease(
      Effect.promise(async () => {
        const server = createServer(() => {
          Effect.runSync(Deferred.succeed(reached, undefined));
        });
        await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
        return server;
      }),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((closed) => {
              server.closeAllConnections();
              server.close(() => closed());
            }),
        ),
    ),
    (server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}/migrated`,
  );

export const stoppedDeploy = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const directory = yield* files.makeTempDirectoryScoped({ prefix: "stopped-deploy-" });
  const migrated = yield* Deferred.make<void>();
  const observer = yield* neverAnswering(migrated);
  const started = startAppsHost({
    directory,
    egress: { allowPrivateAppFetch: true },
    capabilities: withoutAccountsRoute,
  });
  const untilTheHostStopped = yield* Effect.scope;
  yield* Effect.scoped(
    Effect.gen(function* () {
      const host = yield* started;
      yield* host.storeBuild(build, {
        mainModule: "app.js",
        modules: { "app.js": appModule(observer) },
        url: `https://${app}.test.invalid`,
        vendor: null,
        contractVersion: 2,
      });
      const deploying = yield* Effect.forkIn(
        host.deploy(app, build, "organization:local"),
        untilTheHostStopped,
      );
      yield* Effect.raceFirst(
        Deferred.await(migrated),
        Effect.flatMap(Fiber.join(deploying), (ended) =>
          Effect.die(new Error(`The deploy ended before its migration: ${JSON.stringify(ended)}`)),
        ),
      );
    }),
  );
  yield* Effect.sleep(deployIsDeadAfterMs);
  const host = yield* started;
  const read = <A>(request: Parameters<typeof host.records>[1]) =>
    Effect.flatMap(host.records(app, request), (answer) =>
      answer.ok
        ? Effect.succeed(answer.value as A)
        : Effect.die(new Error(JSON.stringify(answer.error))),
    );
  yield* read({ op: "health" });
  const calls = yield* read<ReadonlyArray<Invocation>>({ op: "calls", filter: { limit: 100 } });
  return calls.filter(({ name }) => name === "deploy died").map(({ errorMessage }) => errorMessage);
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
