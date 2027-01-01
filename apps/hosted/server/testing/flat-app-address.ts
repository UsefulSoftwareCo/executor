import type { AppId } from "@executor-js/sdk/core";
import { Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  backgroundApps,
  openBackgroundStorage,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { AppUiBaseUrl, HostedAppRuntime, HostedAppSessions } from "../src/contracts/app-ui.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import { hostedAppSessions } from "../src/implementation/app-sessions.ts";
import { hostedAppUi } from "../src/implementation/app-ui.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";

export interface StoredApp {
  readonly id: AppId;
  readonly slug: string;
  readonly organization: string;
}

export const pagesOver = (apps: ReadonlyArray<StoredApp>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { executor } = yield* backgroundApps({
      owner: "organization:org_background",
      storage: yield* openBackgroundStorage,
    });
    yield* sql`create table organization (id text primary key, slug text not null)`;
    yield* migrateOrganizationRemovals;
    for (const app of apps) {
      const owner = `organization:org_${app.organization}`;
      yield* sql`insert into organization values (${`org_${app.organization}`}, ${app.organization})
        on conflict do nothing`;
      yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values (${`dpl_${app.id}`}, ${`code_${app.id}`}, ${owner}, 'bld_any', '{"accounts":{}}', now(), 1)`;
      yield* sql`insert into executor_apps
        (id, code, owner, name, created_at, slug, active_deployment)
        values (${app.id}, ${`code_${app.id}`}, ${owner}, ${app.slug}, now(), ${app.slug},
          ${`dpl_${app.id}`})`;
    }
    const addresses = appAddresses(
      "https://dashboard.test",
      AppUiBaseUrl.make("https://apps.test"),
      { flat: true },
    );
    const attempts = new Map<string, { value: string; expiresAt: Date }>();
    const sessions = hostedAppSessions(
      {
        adapter: {
          findOne: async <T>({
            where,
          }: {
            where: ReadonlyArray<{ field: string; value: unknown }>;
          }) => {
            const slug = where.find(({ field }) => field === "slug")?.value;
            const id = where.find(({ field }) => field === "id")?.value;
            const found = apps.find(
              ({ organization }) => organization === slug || `org_${organization}` === id,
            );
            return (
              found === undefined
                ? null
                : { id: `org_${found.organization}`, slug: found.organization }
            ) as T | null;
          },
          findMany: async () => [],
        },
        internalAdapter: {
          createVerificationValue: async (row) => {
            attempts.set(row.identifier, { value: row.value, expiresAt: row.expiresAt });
            return { ...row, id: row.identifier, createdAt: new Date(), updatedAt: new Date() };
          },
          findVerificationValue: async (identifier) => {
            const row = attempts.get(identifier);
            return row === undefined
              ? null
              : {
                  ...row,
                  identifier,
                  id: identifier,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                };
          },
          consumeVerificationValue: async () => null,
        },
      },
      crypto,
    );
    const ui = hostedAppUi(addresses);
    const services = Layer.mergeAll(
      Layer.mock(HostedAppRuntime, {}),
      Layer.succeed(HostedAppSessions, sessions),
      Layer.succeed(GroupDatabase, Effect.succeed(sql)),
      Layer.succeed(HostedExecutor, Effect.succeed(executor)),
    );
    const visit = (origin: string, headers: Readonly<Record<string, string>> = {}) =>
      Effect.gen(function* () {
        const { host } = new URL(origin);
        const response = yield* ui.page.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request(`${origin}/`, { headers: { host, accept: "text/html", ...headers } }),
            ),
          ),
          Effect.provide(services),
        );
        const web = HttpServerResponse.toWeb(response);
        const location = web.headers.get("location");
        return {
          status: web.status,
          body: yield* Effect.promise(() => web.text()),
          headers: Object.fromEntries(
            [...web.headers].filter(([name]) => name !== "location" && name !== "set-cookie"),
          ),
          cookies: web.headers.getSetCookie(),
          signIn: location,
        };
      });
    return { sql, addresses, visit };
  }).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]), Effect.orDie);
