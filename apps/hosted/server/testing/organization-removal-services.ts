import { Effect, Exit, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { defaultUrlPolicy } from "@executor-js/utils/url-policy";
import {
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
  versionOf,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { AppSlug } from "../../../../packages/sdk/src/contracts/app-slug.ts";
import type { ResourceLifecycle } from "../../../../packages/sdk/src/contracts/executor.ts";
import { OwnerServices } from "../../../../packages/sdk/src/implementation/owners.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  OwnerId,
  ProviderId,
  WebhookId,
} from "../../../../packages/sdk/src/contracts/shared.ts";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { SessionAuthentication } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { OrganizationIcons, type OrganizationId } from "../src/contracts/organization.ts";
import {
  decodeOrganizationRemovalInput,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  type OrganizationRemovalStepName,
  type OrganizationRemovalStepRunner,
} from "../src/contracts/organization-removal.ts";
import { removeOrganizationDurably } from "../src/implementation/organization-removal.ts";

const vendor = "https://vendor.test";
const removedOwner = OwnerId.make("organization:org_here");
const otherOwner = OwnerId.make("organization:org_elsewhere");
const otherApp = AppId.make("app_elsewhere");
const signIn = { here: AccountId.make("acc_here"), elsewhere: AccountId.make("acc_elsewhere") };

const vendorProvider = ProviderId.make("prv_vendor");
const response = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
};
const definition = {
  name: "Vendor",
  auth: { oauth: { type: "oauth2", discover: vendor, response } },
};

const vendorService = () => {
  const requests: Array<string> = [];
  let consented = true;
  const httpClient = HttpClient.make((request) =>
    Effect.gen(function* () {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (path === "/revoke") {
        consented = false;
        return HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }));
      }
      if (path === "/token")
        return HttpClientResponse.fromWeb(
          request,
          consented
            ? Response.json({ access_token: "renewed", token_type: "Bearer", expires_in: 3600 })
            : Response.json({ error: "invalid_grant" }, { status: 400 }),
        );
      return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
    }),
  );
  return { requests, httpClient };
};

export const refusedRemovalInput = (input: unknown) =>
  Effect.map(Effect.exit(decodeOrganizationRemovalInput(input)), Exit.isFailure);

export const removalFrom = (
  input: unknown,
  {
    liveWebhook,
    stopsFirstAt,
  }: { liveWebhook: boolean; stopsFirstAt?: OrganizationRemovalStepName },
) =>
  Effect.gen(function* () {
    const storage = yield* Layer.build(backgroundDatabase);
    return yield* savedRemoval(input, liveWebhook, stopsFirstAt).pipe(Effect.provide(storage));
  });

const savedRemoval = (
  input: unknown,
  liveWebhook: boolean,
  stopsFirstAt: OrganizationRemovalStepName | undefined,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { requests, httpClient } = vendorService();
    const { db, executor } = yield* backgroundApps({
      owner: removedOwner,
      storage: yield* openBackgroundStorage,
      oauth: { httpClient, clientName: "Executor", urlPolicy: defaultUrlPolicy },
      hooks: {
        newFormatAccounts: { linked: () => Effect.succeed(true) },
      } as unknown as ResourceLifecycle,
    });
    const credentials = yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto);
    yield* db.create("providers", { id: vendorProvider, definition });
    const connect = (id: AccountId, owner: OwnerId) =>
      Effect.gen(function* () {
        const fields = { access_token: `access-${id}` };
        yield* db.create("accounts", {
          id,
          owner,
          provider: vendorProvider,
          method: "oauth",
          label: id,
          encryptedCredentials: yield* credentials.encrypt(id, Redacted.make(fields)),
          createdAt: new Date(0),
        });
        yield* db.create("oauthGrants", {
          id,
          encrypted: yield* credentials.encrypt(
            id,
            Redacted.make({
              server: {
                issuer: vendor,
                authorization_endpoint: `${vendor}/authorize`,
                token_endpoint: `${vendor}/token`,
                revocation_endpoint: `${vendor}/revoke`,
              },
              client: { client_id: "shared", token_endpoint_auth_method: "none" },
              refreshToken: `refresh-${id}`,
              response,
              expiresAt: 1,
              fields,
            }),
          ),
          status: "ready_connected",
          updatedAt: new Date(),
        });
      });
    yield* connect(signIn.here, removedOwner);
    yield* connect(signIn.elsewhere, otherOwner);
    yield* db.create("apps", {
      id: otherApp,
      code: AppCodeId.make("code_elsewhere"),
      repository: null,
      owner: otherOwner,
      name: "elsewhere",
      activeDeployment: null,
      copiedFrom: null,
      createdAt: new Date(0),
      slug: AppSlug.make("elsewhere"),
    });
    if (liveWebhook) {
      const id = WebhookId.make("whk_live");
      yield* db.create("webhooks", {
        id,
        app: backgroundApp,
        owner: removedOwner,
        actor: null,
        key: "key",
        deployment: versionOf(backgroundApp, "active"),
        name: "changes",
        sourceAccount: signIn.here,
        callbackUrl: "https://executor.example/hook",
        accounts: {},
        status: "active",
        revision: "1",
        leaseUntil: new Date(0),
        failure: null,
        encrypted: yield* credentials.encrypt(
          id,
          Redacted.make({ config: {}, secret: "secret", state: null }),
        ),
        createdAt: new Date(0),
      });
    }

    let stopped = false;
    const run = Effect.gen(function* () {
      const { organization, services } = yield* decodeOrganizationRemovalInput(input);
      const steps: OrganizationRemovalStepRunner = (step, _retries, work) =>
        Effect.suspend(() => {
          const failed = () => new OrganizationRemovalFailed({ organization, step });
          if (step === stopsFirstAt && !stopped) {
            stopped = true;
            return Effect.fail(failed());
          }
          return Effect.mapError(work, failed);
        });
      yield* removeOrganizationDurably(organization, steps).pipe(
        Effect.provideService(OwnerServices, services ?? "end-sign-ins"),
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostedExecutor, Effect.succeed(executor)),
          Layer.succeed(SessionAuthentication, {
            removeOrganization: () => Effect.succeed({ logo: null }),
          } as unknown as SessionAuthentication["Service"]),
          Layer.succeed(OrganizationIcons, {} as OrganizationIcons["Service"]),
          Layer.succeed(OrganizationRemovals, {
            clearHistory: () => Effect.succeed(null),
            deleteRecord: () => Effect.void,
            recordLogo: () => Effect.void,
            read: (organization: OrganizationId) =>
              Effect.succeed({ organization, instance: "run", status: "running", logo: null }),
            finish: () => Effect.void,
          } as unknown as OrganizationRemovals["Service"]),
        ),
      ),
      Effect.exit,
    );
    const first = yield* run;
    const last = stopped ? yield* run : first;
    const sent = [...requests];
    const [left] = yield* sql<{ readonly n: number }>`select (
        (select count(*) from executor_apps where owner = ${removedOwner})
        + (select count(*) from executor_accounts where owner = ${removedOwner})
        + (select count(*) from executor_oauth_grants where id = ${signIn.here})
        + (select count(*) from executor_webhooks where owner = ${removedOwner})
        + (select count(*) from executor_deployments where owner = ${removedOwner}))::int as n`;
    const elsewhere = yield* executor.brokeredAccounts
      .resolve({ app: { id: otherApp, owner: otherOwner }, account: signIn.elsewhere })
      .pipe(
        Effect.map(({ fields }) => Redacted.value(fields)["access_token"]),
        Effect.catch(() => Effect.succeed("signed out")),
      );
    return { finished: last._tag, sent, left: left?.n, elsewhere };
  });
