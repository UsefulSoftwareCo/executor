import {
  HostedExecutor,
  makeOrganizationRemovals,
  migrateOrganizationRemovals,
} from "@executor-js/hosted-server";
import {
  appAddresses,
  appSessionCookie,
  AppUiBaseUrl,
  HostedAppSessions,
  hostedAppSessions,
  hostedAppUi,
} from "@executor-js/hosted-server/app-ui";
import { Principal } from "@executor-js/hosted-server/auth";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { OrganizationId, OrganizationSlug } from "@executor-js/hosted-server/organization";
import { emptyDatabase } from "@executor-js/lab";
import { AppId, WebhookId, AppSlug } from "@executor-js/sdk/core";
import { AppReturnPath } from "apps/ui/auth/contracts";
import { Effect, Layer, Option, Redacted } from "effect";
import { Cookies, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { appFormat } from "../src/implementation/app-format.ts";
import {
  refusingRemovedAddresses,
  refusingRemovedOrganization,
  replayedToExisting,
} from "../src/implementation/removed-organization-doors.ts";
import { replayOutcomeHeader } from "../src/contracts/webhook-overflow.ts";
import { replayOutcome } from "../src/implementation/webhook-overflow-object.ts";

const burstSize = 444;

export const doors = (subscriptions: "executor_webhooks" | "executor_event_subscriptions") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* sql`create table ${sql(subscriptions)} (id text primary key, owner text not null)`;
    yield* sql`insert into ${sql(subscriptions)} values
      ('to_removed', 'organization:org_removed'), ('to_live', 'organization:org_live')`;
    yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
      values ('org_removed', 'org_removed')`;
    let read: "answers" | "fails" | "dies" | "hangs" = "answers";
    const withSql = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      read === "answers"
        ? Effect.provideService(effect, SqlClient.SqlClient, sql)
        : read === "fails"
          ? Effect.fail(new Error("unreachable"))
          : read === "dies"
            ? Effect.die(new Error("no connection"))
            : Effect.never;
    const handled: Array<string> = [];
    const handler = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      handled.push(yield* request.text);
      return HttpServerResponse.empty({ status: 202 });
    });
    const web = HttpRouter.toWebHandler(
      HttpRouter.add(
        "POST",
        "/hooks/:subscriptionId",
        refusingRemovedOrganization(withSql, subscriptions)(handler),
      ).pipe(Layer.orDie),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));
    const send = (subscription: string) =>
      Effect.promise(async () => {
        let bodyRead = false;
        const body = new ReadableStream(
          {
            pull: (controller) => {
              bodyRead = true;
              controller.enqueue(new TextEncoder().encode(subscription));
              controller.close();
            },
          },
          { highWaterMark: 0 },
        );
        const response = await web.handler(
          new Request(`http://cloud.test/hooks/${subscription}`, {
            method: "POST",
            body,
            duplex: "half",
          } as RequestInit),
        );
        return { status: response.status, read: bodyRead };
      });
    const removed = yield* send("to_removed");
    const live = yield* send("to_live");
    const unknown = yield* send("to_nobody");
    const unread: Record<string, unknown> = {};
    for (const failure of ["fails", "dies", "hangs"] as const) {
      read = failure;
      unread[failure] = yield* send("to_live");
    }
    const beforeBurst = handled.length;
    const burst = Array.from({ length: burstSize }, () => send("to_live"));
    const statuses = new Set(
      (yield* Effect.all(burst, { concurrency: "unbounded" })).map(({ status }) => status),
    );
    return {
      removed,
      live,
      unknown,
      unread,
      handled: handled.slice(0, beforeBurst),
      burst: { statuses: [...statuses], handled: handled.length - beforeBurst },
    };
  }).pipe(Effect.scoped, Effect.provide(emptyDatabase()));

const saved = {
  removed: WebhookId.make("whk_0a6c1d1e-5b1f-4c0b-9b1e-0d6b8a0f1c01"),
  live: WebhookId.make("whk_0a6c1d1e-5b1f-4c0b-9b1e-0d6b8a0f1c02"),
};

export const savedDeliveriesSentTo = (organizations: ReadonlyArray<"removed" | "live">) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* sql`create table executor_webhooks (id text primary key, owner text not null)`;
    yield* sql`insert into executor_webhooks values
      (${saved.removed}, 'organization:org_removed'), (${saved.live}, 'organization:org_live')`;
    yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
      values ('org_removed', 'org_removed')`;
    const handled: Array<string> = [];
    const web = HttpRouter.toWebHandler(
      HttpRouter.add(
        "POST",
        "/saved/:appId/:subscriptionId",
        replayedToExisting((effect) => Effect.provideService(effect, SqlClient.SqlClient, sql), {
          open: (_subscription, sealed) =>
            Effect.sync(() => JSON.parse(new TextDecoder().decode(sealed))),
        })(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            handled.push(yield* request.text);
            return HttpServerResponse.empty({ status: 202 });
          }),
        ),
      ).pipe(Layer.orDie),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));
    const answers = yield* Effect.forEach(organizations, (organization) =>
      Effect.promise(async () => {
        const response = await web.handler(
          new Request(`http://cloud.test/saved/${app}/${saved[organization]}`, {
            method: "POST",
            body: JSON.stringify({
              search: "",
              method: "POST",
              headers: {},
              body: Buffer.from(organization).toString("base64"),
            }),
          }),
        );
        return replayOutcome(response.status, response.headers.get(replayOutcomeHeader));
      }),
    );
    return { answers, handled };
  }).pipe(Effect.scoped, Effect.provide(emptyDatabase()));

const app = AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303");
const user = Principal.fields.userId.make("user");
const session = Principal.fields.sessionId.make("session");
const organization = OrganizationId.make("org_team");
const slug = OrganizationSlug.make("team");
const origin = "https://notes.team.apps.example.com";

const memoryAdapters = () => {
  const values = new Map<string, { value: string; expiresAt: Date }>();
  const rows: Readonly<Record<string, unknown>> = {
    organization: { id: organization, slug },
    member: { role: "member" },
    session: { userId: user, expiresAt: new Date(Date.now() + 3_600_000), impersonatedBy: null },
  };
  const found = (identifier: string) => {
    const row = values.get(identifier);
    return row === undefined
      ? null
      : { id: identifier, identifier, createdAt: new Date(), updatedAt: new Date(), ...row };
  };
  return {
    adapter: {
      findOne: async <T>({ model }: { readonly model: string }) => (rows[model] ?? null) as T,
      findMany: async () => [],
    },
    internalAdapter: {
      createVerificationValue: async (row: {
        readonly identifier: string;
        readonly value: string;
        readonly expiresAt: Date;
      }) => {
        values.set(row.identifier, row);
        return { id: row.identifier, createdAt: new Date(), updatedAt: new Date(), ...row };
      },
      findVerificationValue: async (identifier: string) => found(identifier),
      consumeVerificationValue: async (identifier: string) => {
        const row = found(identifier);
        values.delete(identifier);
        return row;
      },
    },
  };
};

export const signInCompletedAfter = (end: "nothing" | "removal" | "unread") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    const { tombstones } = makeOrganizationRemovals(Effect.succeed(sql));
    const sessions = refusingRemovedAddresses(
      hostedAppSessions(memoryAdapters(), globalThis.crypto),
      (id) => (end === "unread" ? Effect.fail("unreachable") : tombstones(id)),
    );
    const target = { app, organization, slug, origin };
    const { request, proof } = yield* sessions.begin(target, AppReturnPath.make("/notes"));
    const code = yield* sessions.grant(request, target, session, user);
    if (end === "removal")
      yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
        values (${organization}, ${organization})`;
    const ui = hostedAppUi(
      appAddresses("https://example.com", AppUiBaseUrl.make("https://apps.example.com")),
    );
    const url = new URL("/_executor/auth/callback", origin);
    url.searchParams.set("request", request);
    url.searchParams.set("code", Redacted.value(code));
    const response = yield* ui.callback.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(url, {
            headers: {
              host: url.host,
              cookie: `__Host-executor_app_attempt_${request}=${Redacted.value(proof)}`,
            },
          }),
        ),
      ),
      Effect.provideService(HostedAppSessions, sessions),
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(
        HostedExecutor,
        Effect.succeed({ apps: { list: () => Effect.succeed([{ id: app }]) } } as never),
      ),
    );
    return {
      status: response.status,
      signedIn: Option.isSome(Cookies.get(response.cookies, appSessionCookie(origin))),
    };
  }).pipe(Effect.provide(emptyDatabase()));

export const formatsFound = (owner: (organization: string) => string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* sql`create table organization (id text primary key, slug text not null)`;
    yield* sql`create table executor_apps
      (id text primary key, owner text not null, slug text not null, active_deployment text)`;
    yield* sql`create table apps_host_active (app text primary key)`;
    const addresses = appAddresses(
      "https://example.com",
      AppUiBaseUrl.make("https://apps.example.com"),
      { flat: true },
    );
    const apps = [
      { name: "today", id: AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303") },
      { name: "hosted", id: AppId.make("app_0d8f6c1a-6a0e-4f7b-9b1d-4a3e8c7b2f10") },
    ];
    const owners = ["live", "removed"].map((name) => ({ name, slug: OrganizationSlug.make(name) }));
    const found: Record<string, string | null> = {};
    for (const { name, slug } of owners)
      yield* sql`insert into organization values (${`org_${name}`}, ${slug})`;
    yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
      values ('org_removed', 'org_removed')`;
    for (const { name, slug } of owners)
      for (const app of apps) {
        yield* sql`delete from executor_apps`;
        yield* sql`delete from apps_host_active`;
        yield* sql`insert into executor_apps
          values (${app.id}, ${owner(`org_${name}`)}, ${app.name}, 'deployment')`;
        if (app.name === "hosted") yield* sql`insert into apps_host_active values (${app.id})`;
        const named = { id: app.id, slug: AppSlug.make(app.name) };
        for (const [form, address] of [
          ["old", yield* addresses.origin(named, slug)],
          ["new", yield* addresses.flatOrigin(named)],
        ] as const) {
          const target = Option.getOrThrow(addresses.fromHost(new URL(address).host));
          found[`${name} ${app.name} ${form}`] = yield* appFormat(sql, target);
        }
      }
    return found;
  }).pipe(Effect.provide(emptyDatabase()));
