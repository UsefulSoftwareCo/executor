import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigProvider, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";
import type { HostReport } from "../../../contracts/surface.ts";
import { recordConfigReads } from "../config-recorder.ts";
import { readDatabaseSchema } from "../database-catalog.ts";
import { recordRoutes } from "../route-recorder.ts";
import { describeServedHost } from "../served-http.ts";
import { probeAppId, probePort, servedHostArguments } from "./arguments.ts";
import { onProbeClock } from "../probe-clock.ts";
import { useStandIns } from "./stand-ins.ts";

const { root, directory, output, reference, environment } = servedHostArguments();
useStandIns(reference);
const recorder = recordRoutes();
const apiKey = "a".repeat(64);
const config = recordConfigReads(root, {
  ...environment,
  EXECUTOR_DATA_DIR: directory,
  EXECUTOR_API_KEY: apiKey,
  EXECUTOR_ENCRYPTION_KEY: "b".repeat(64),
});
const { ScheduleHostReady } = await import("@executor-js/sdk/scheduling");
const { localApi } = await import("../../../../../apps/local/server/src/implementation/server.ts");
const { localConfiguration } =
  await import("../../../../../apps/local/server/src/implementation/bootstrap.ts");
const { makeLocalAuth, sessionCookie } =
  await import("../../../../../apps/local/server/src/implementation/auth.ts");
const { localServices } = await import("../../../../../apps/local/server/src/node.ts");
const { appOrigin, appSessionCookie } =
  await import("../../../../../apps/local/server/src/contracts/app-ui.ts");
const { AppId } = await import("@executor-js/sdk");
const { desktopReturnWaitMillis } =
  await import("../../../../../apps/local/server/src/contracts/desktop-return.ts");

const served = onProbeClock([desktopReturnWaitMillis], (clock) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(localServices(directory));
    return yield* Effect.gen(function* () {
      const settings = yield* localConfiguration(process.platform);
      const auth = yield* makeLocalAuth(
        globalThis.crypto,
        settings.directory,
        settings.encryptionKey,
      );
      const handler = yield* HttpRouter.toHttpEffect(
        localApi({ ...settings, port: probePort }, globalThis.crypto, auth, { product: "cli" }),
      ).pipe(Effect.provideService(ScheduleHostReady, Effect.void));
      const dashboardCookie = sessionCookie({ port: probePort, browserOrigin: undefined });
      const app = AppId.make(`app_${probeAppId}`);
      const target = { app, origin: appOrigin(app, probePort) };
      const { session: dashboard } = yield* auth.exchange((yield* auth.issue()).token);
      const parent = yield* auth.identify(Redacted.value(dashboard));
      if (parent === undefined) return yield* Effect.die("The dashboard session did not verify");
      const appSession = yield* auth.exchangeApp(
        target,
        (yield* auth.issueApp(target, parent)).token,
      );
      const callers = {
        apiKey: { label: "API key", headers: { authorization: `Bearer ${apiKey}` } },
        dashboard: {
          label: "dashboard session",
          headers: { cookie: `${dashboardCookie}=${Redacted.value(dashboard)}` },
        },
        app: {
          label: "app session",
          headers: { cookie: `${appSessionCookie(probePort)}=${Redacted.value(appSession)}` },
        },
      };
      return yield* describeServedHost({
        recorder,
        handler: handler.pipe(Effect.provideContext(services)),
        clock,
        hosts: [
          { label: "product", host: `127.0.0.1:${probePort}` },
          { label: "app UI", host: `app-${probeAppId}.localhost:${probePort}` },
        ],
        setup: () =>
          Effect.succeed({
            callers: {
              product: [callers.apiKey, callers.dashboard],
              "app UI": [callers.apiKey, callers.dashboard, callers.app],
            },
            parameters: {},
          }),
      });
    }).pipe(Effect.provideContext(services));
  }),
).pipe(Effect.scoped);

NodeRuntime.runMain(
  Effect.gen(function* () {
    const http = yield* served;
    const databases = yield* Effect.promise(() =>
      Promise.all(
        ["executor", "browser-auth", "mcp-auth"].map((name) =>
          readDatabaseSchema(name, join(directory, `${name}.pglite`)),
        ),
      ),
    );
    const report: HostReport = { http, config: config.reads(), databases };
    return yield* Effect.sync(() => {
      writeFileSync(output, JSON.stringify(report));
      process.exit(0);
    });
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(ConfigProvider.ConfigProvider, config.provider),
  ),
);
