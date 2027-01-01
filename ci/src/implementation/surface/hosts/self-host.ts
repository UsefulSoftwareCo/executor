import * as BunCrypto from "@effect/platform-bun/BunCrypto";
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer";
import * as BunServices from "@effect/platform-bun/BunServices";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import type { HostReport } from "../../../contracts/surface.ts";
import { recordConfigReads } from "../config-recorder.ts";
import { readDatabaseSchema } from "../database-catalog.ts";
import { recordRoutes } from "../route-recorder.ts";
import { describeServedHost } from "../served-http.ts";
import { onProbeClock } from "../probe-clock.ts";
import { servedHostArguments } from "./arguments.ts";

const dashboardOrigin = "localhost:4400";
const { root, directory, output, reference, environment } = servedHostArguments();
const recorder = recordRoutes();
const config = recordConfigReads(root, {
  ...environment,
  EXECUTOR_DATA_DIR: directory,
  BETTER_AUTH_URL: `http://${dashboardOrigin}`,
  EXECUTOR_INSTALL_ID: "00000000-0000-4000-8000-000000000000",
});
const { ScheduleHostReady } = await import("@executor-js/sdk/scheduling");
const { executorSkillFiles, readExecutorSkillDocuments } =
  await import("@executor-js/app-templates/executor");
const { safeHttpClient } = await import("@executor-js/utils/safe-fetch/bun");
const { urlPolicyConfig } = await import("@executor-js/utils/url-policy");
const { selfHostRouteMap } =
  await import("../../../../../apps/hosted/self-host/src/implementation/routes.ts");
const { selfHostExecutor } = await import("../../../../../apps/hosted/self-host/src/executor.ts");
const { selfHostDatabase } = await import("../../../../../apps/hosted/self-host/src/database.ts");
const { selfHostConfiguration } =
  await import("../../../../../apps/hosted/self-host/src/implementation/bootstrap.ts");

const dashboardDocument = Effect.succeed(HttpServerResponse.empty({ status: 200 }));

const served = onProbeClock([], (clock) =>
  Effect.gen(function* () {
    const configuration = yield* selfHostConfiguration;
    return yield* Effect.gen(function* () {
      const skills = executorSkillFiles({
        ...Object.fromEntries(yield* readExecutorSkillDocuments),
        "framework-reference.json": readFileSync(reference, "utf8"),
      });
      const policy = yield* urlPolicyConfig;
      const egress = { policy, client: yield* safeHttpClient(policy) };
      const executorServices = Layer.succeedContext(
        yield* Layer.build(selfHostExecutor(egress, false)),
      );
      const routes = yield* selfHostRouteMap({
        skills,
        egress,
        executorServices,
        dashboard: dashboardDocument,
        updateCheckStore: {
          location: join(directory, "update-check.json"),
          read: Effect.succeedNone,
          write: () => Effect.void,
        },
      }).pipe(Effect.provideService(ScheduleHostReady, Effect.void));
      const handler = yield* HttpRouter.toHttpEffect(routes);
      return yield* describeServedHost({
        recorder,
        handler,
        clock,
        hosts: [
          { label: "product", host: dashboardOrigin },
          { label: "app UI", host: `probe.probe.${dashboardOrigin}` },
        ],
        setup: (request) =>
          Effect.gen(function* () {
            const browser = {
              origin: `http://${dashboardOrigin}`,
              "content-type": "application/json",
            };
            const signedUp = yield* request({
              host: dashboardOrigin,
              method: "POST",
              path: "/api/auth/self-host/setup",
              headers: browser,
              body: JSON.stringify({
                name: "Surface Owner",
                email: "owner@surface.invalid",
                password: "surface-probe-password",
                organizationName: "Surface",
              }),
            });
            const cookie = signedUp.headers
              .getSetCookie()
              .map((entry) => entry.split(";")[0])
              .join("; ");
            if (!signedUp.ok || cookie === "")
              return yield* Effect.die(`First-run setup answered ${signedUp.status}`);
            const listed = yield* request({
              host: dashboardOrigin,
              method: "GET",
              path: "/api/auth/organization/list",
              headers: { cookie },
            });
            const organizations = yield* Effect.promise(() => listed.json());
            const organization = Schema.decodeUnknownSync(
              Schema.Tuple([Schema.Struct({ id: Schema.String, slug: Schema.String })]),
            )(organizations)[0];
            const created = yield* request({
              host: dashboardOrigin,
              method: "POST",
              path: "/api/auth/api-key/create",
              headers: { ...browser, cookie },
              body: JSON.stringify({
                name: "Surface probe",
                metadata: { organization: organization.id },
              }),
            });
            const { key } = Schema.decodeUnknownSync(Schema.Struct({ key: Schema.String }))(
              yield* Effect.promise(() => created.json()),
            );
            const member = { label: "signed-in member", headers: { cookie } };
            const apiKey = {
              label: "organization API key",
              headers: { authorization: `Bearer ${key}` },
            };
            return {
              callers: { product: [member, apiKey], "app UI": [member, apiKey] },
              parameters: { organization: organization.slug },
            };
          }),
      });
    }).pipe(
      Effect.provide(selfHostDatabase),
      Effect.provide(BunHttpServer.layerHttpServices),
      Effect.provideService(ConfigProvider.ConfigProvider, configuration),
    );
  }),
).pipe(Effect.scoped);

const program = Effect.gen(function* () {
  const http = yield* served;
  const databases = [
    yield* Effect.promise(() => readDatabaseSchema("hosted", join(directory, "hosted.pglite"))),
  ];
  const report: HostReport = { http, config: config.reads(), databases };
  yield* Effect.sync(() => writeFileSync(output, JSON.stringify(report)));
}).pipe(
  Effect.provide(Layer.mergeAll(BunServices.layer, BunCrypto.layerDigest)),
  Effect.provideService(ConfigProvider.ConfigProvider, config.provider),
);

await Effect.runPromise(program);
process.exit(0);
