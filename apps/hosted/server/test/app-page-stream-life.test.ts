import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { AppId, AppSlug, VersionId, type App, type Executor } from "@executor-js/sdk/core";
import { AppUiApi, UiFailed, UiForbidden, UiUnauthorized } from "apps/ui/contracts";
import { Clock, Duration, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import type { SqlClient } from "effect/sql";
import { AppUiBaseUrl, HostedAppRuntime, HostedAppSessions } from "../src/contracts/app-ui.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  OrganizationId,
  OrganizationSlug,
  organizationOwner,
} from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import { hostedAppUi } from "../src/implementation/app-ui.ts";
import { requestServices } from "../src/implementation/request-services.ts";
import declarations from "./app-page-stream-life.verifies.ts";

const organization = { id: OrganizationId.make("org_one"), slug: OrganizationSlug.make("team") };
const version = VersionId.make("dpl_5f371fbe-b04b-4de7-a943-2ec1220da303");
const app = {
  id: AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303"),
  slug: AppSlug.make("notes"),
  owner: organizationOwner(organization.id),
  activeVersion: version,
  requirements: { accounts: {} },
} as unknown as App;
const memberRow = (() => Effect.succeed([{ role: "member" }])) as unknown as SqlClient.SqlClient;

const refusals = {
  ended: () => new UiUnauthorized(),
  forbidden: () => new UiForbidden(),
  unreadable: () => new UiFailed({ reason: "unavailable" }),
};

const openStream = (
  clock: Clock.Clock,
  path: "/_executor/version" | "/_executor/api/subscribe",
  changes: number,
  access: "kept" | keyof typeof refusals = "kept",
  accept = "text/event-stream",
) =>
  Effect.gen(function* () {
    const seen = { checks: 0, sources: 0 };
    const addresses = appAddresses(
      "https://dashboard.test",
      AppUiBaseUrl.make("https://apps.test"),
    );
    const ui = hostedAppUi(addresses);
    const origin = yield* addresses.origin(app, organization.slug);
    const executor = Effect.succeed({
      apps: { list: () => Effect.succeed([app]) },
      appData: {
        subscribe: () =>
          Effect.sync(() => {
            seen.sources++;
            return Stream.tick(Duration.seconds(changes)).pipe(
              Stream.map((_, revision) => ({ revision, value: revision })),
              Stream.ensuring(Effect.sync(() => seen.sources--)),
            );
          }),
      },
    }) as unknown as Effect.Effect<Executor>;
    const services = requestServices(
      Layer.mergeAll(
        Layer.mock(HostedAppRuntime, {}),
        Layer.mock(HostedAppSessions, {
          organization: () => Effect.succeed(organization),
          current: () =>
            Effect.suspend(() => {
              seen.checks++;
              return access === "kept"
                ? Effect.succeed({ userId: "user_one" })
                : Effect.fail(refusals[access]());
            }),
        }),
        Layer.succeed(GroupDatabase, Effect.succeed(memberRow)),
        Layer.succeed(HostedExecutor, executor),
      ),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(
      Layer.mergeAll(
        HttpApiBuilder.layer(AppUiApi).pipe(
          Layer.provide(ui.calls),
          Layer.provide(ui.sessionAccess.combine(services).layer),
        ),
        HttpRouter.add("GET", "/_executor/version", ui.versions).pipe(
          Layer.provide(services.layer),
        ),
      ).pipe(
        Layer.provideMerge(HttpServer.layerServices),
        Layer.provideMerge(Layer.succeed(Clock.Clock, clock)),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const headers = {
      host: new URL(origin).host,
      cookie: `__Host-executor_app=${"1".repeat(64)}`,
      origin,
      accept,
      "content-type": "application/json",
    };
    const response = yield* Effect.promise(() =>
      handler(
        path === "/_executor/version"
          ? new Request(`${origin}${path}`, { headers })
          : new Request(`${origin}${path}`, {
              method: "POST",
              headers,
              body: JSON.stringify({ version, name: "notes", input: {} }),
            }),
      ),
    );
    const body = response.body;
    if (body === null) throw new Error("A live stream has a body");
    const read = yield* Stream.fromReadableStream({
      evaluate: () => body,
      onError: (cause) => cause,
    }).pipe(Stream.decodeText, Stream.mkString, Effect.forkScoped);
    return { seen, read, response };
  });

tests(declarations, {
  "ends-by-itself": property(
    {
      path: Schema.Literals(["/_executor/version", "/_executor/api/subscribe"]),
      changes: Schema.Literals([3, 60, 7200]),
    },
    ({ path, changes }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const { seen, read, response } = yield* openStream(clock.clock, path, changes);
        expect(response.status).toBe(200);
        yield* clock.sleeping("5 seconds");
        yield* clock.advance("24 minutes");
        expect(seen.checks).toBeGreaterThanOrEqual((24 * 60) / 5);
        expect(yield* clock.pending).not.toEqual([]);
        yield* clock.advance("7 minutes");
        expect(yield* clock.pending).toEqual([]);
        expect(seen.sources).toBe(0);
        expect(yield* Fiber.join(read)).not.toContain("revoked");
      }).pipe(Effect.scoped),
    {
      runs: 4,
      regressions: {
        "the version stream": { path: "/_executor/version", changes: 60 },
        "a query that rarely changes": { path: "/_executor/api/subscribe", changes: 7200 },
        "a query that changes all the time": { path: "/_executor/api/subscribe", changes: 3 },
      },
    },
  ),
  "opened-together-end-apart": property(
    { path: Schema.Literals(["/_executor/version", "/_executor/api/subscribe"]) },
    ({ path }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        yield* Effect.replicateEffect(openStream(clock.clock, path, 60), 6, { discard: true });
        yield* clock.sleeping("5 seconds", 6);
        const ends = (yield* clock.pending)
          .map(({ deadline }) => deadline / 60_000)
          .filter((minutes) => minutes > 2);
        expect(ends).toHaveLength(6);
        expect(new Set(ends).size).toBeGreaterThan(1);
        for (const minutes of ends) {
          expect(minutes).toBeGreaterThanOrEqual(25);
          expect(minutes).toBeLessThanOrEqual(30);
        }
      }).pipe(Effect.scoped),
    {
      runs: 2,
      regressions: {
        "version streams": { path: "/_executor/version" },
        "query streams": { path: "/_executor/api/subscribe" },
      },
    },
  ),
  "a-refusal-reaches-the-page": property(
    { access: Schema.Literals(["ended", "forbidden", "unreadable"]) },
    ({ access }) =>
      Effect.gen(function* () {
        const { clock } = yield* makeControlledClock(0);
        const open = (accept: string) =>
          openStream(clock, "/_executor/version", 60, access, accept);
        const page = yield* open("text/event-stream");
        expect(page.response.status).toBe(200);
        expect(page.response.headers.get("content-type")).toContain("text/event-stream");
        const heard = yield* Fiber.join(page.read);
        expect(heard.includes("event: revoked")).toBe(access !== "unreadable");
        expect(heard).not.toContain("event: version");
        const other = yield* open("*/*");
        expect(other.response.status).toBe({ ended: 401, forbidden: 403, unreadable: 422 }[access]);
      }).pipe(Effect.scoped),
    {
      runs: 3,
      regressions: {
        "a sign-in that ended": { access: "ended" },
        "access taken away": { access: "forbidden" },
        "access that cannot be read": { access: "unreadable" },
      },
    },
  ),
});
