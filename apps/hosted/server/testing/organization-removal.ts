import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
  versionOf,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { OwnerId, WebhookId } from "../../../../packages/sdk/src/contracts/shared.ts";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { SessionAuthentication } from "../src/contracts/auth.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import {
  CurrentOrganization,
  OrganizationIcons,
  OrganizationId,
} from "../src/contracts/organization.ts";
import {
  OrganizationRemovalFailed,
  OrganizationRemovals,
  type OrganizationRemovalStepRunner,
} from "../src/contracts/organization-removal.ts";
import {
  previewOrganizationRemoval,
  removeOrganizationDurably,
} from "../src/implementation/organization-removal.ts";

const organization = OrganizationId.make("org_here");
const owner = OwnerId.make(`organization:${organization}`);

export type SavedWebhook = {
  readonly status: "active" | "setup-required" | "disabled" | "stopped";
  readonly byHand: boolean;
};

const steps: OrganizationRemovalStepRunner = (step, _retries, work) =>
  work.pipe(Effect.mapError(() => new OrganizationRemovalFailed({ organization, step })));

export const organizationWithWebhooks = (saved: ReadonlyArray<SavedWebhook>) =>
  Effect.gen(function* () {
    const storage = yield* Layer.build(backgroundDatabase);
    return yield* savedOrganization(saved).pipe(Effect.provide(storage));
  });

const savedOrganization = (saved: ReadonlyArray<SavedWebhook>) =>
  Effect.gen(function* () {
    const { db, executor, connect } = yield* backgroundApps({
      owner,
      storage: yield* openBackgroundStorage,
    });
    const credentials = yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto);
    yield* connect("source");
    for (const [index, { status, byHand }] of saved.entries()) {
      const id = WebhookId.make(`whk_${index}`);
      yield* db.create("webhooks", {
        id,
        app: backgroundApp,
        owner,
        actor: null,
        key: `key-${index}`,
        deployment: versionOf(backgroundApp, "active"),
        name: "changes",
        sourceAccount: accountOf("source"),
        callbackUrl: "https://executor.example/hook",
        accounts: {},
        status,
        revision: "1",
        leaseUntil: new Date(0),
        failure: null,
        encrypted: yield* credentials.encrypt(
          id,
          Redacted.make({
            config: {},
            secret: "secret",
            state: null,
            ...(byHand
              ? {
                  setup: {
                    instructions: "Add it at the service.",
                    signingSecret: "executor",
                    stateSchema: {},
                  },
                }
              : {}),
          }),
        ),
        createdAt: new Date(index),
      });
    }
    const services = Layer.mergeAll(
      Layer.succeed(GroupDatabase, Effect.succeed(yield* SqlClient.SqlClient)),
      Layer.succeed(HostedExecutor, Effect.succeed(executor)),
      Layer.succeed(CurrentOrganization, {
        organization,
        owner,
        role: "owner",
      }),
      Layer.succeed(SessionAuthentication, {
        removeOrganization: () => Effect.succeed({ logo: null }),
      } as unknown as SessionAuthentication["Service"]),
      Layer.succeed(OrganizationIcons, {} as OrganizationIcons["Service"]),
      Layer.succeed(OrganizationRemovals, {
        clearHistory: () => Effect.succeed(null),
        deleteRecord: () => Effect.void,
        recordLogo: () => Effect.void,
        read: () =>
          Effect.succeed({ organization, instance: "run", status: "running", logo: null }),
        finish: () => Effect.void,
      } as unknown as OrganizationRemovals["Service"]),
    );
    const apps = Effect.map(executor.apps.list({ owner }), (listed) => listed.length);
    return {
      preview: previewOrganizationRemoval.pipe(Effect.provide(services)),
      remove: removeOrganizationDurably(organization, steps).pipe(Effect.provide(services)),
      apps,
    };
  });
