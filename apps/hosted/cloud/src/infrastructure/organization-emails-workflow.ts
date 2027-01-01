import { GroupDatabase } from "@executor-js/hosted-server/groups";
import type { OrganizationId } from "@executor-js/hosted-server";
import { aesGcmCredentials, WorkflowRunId } from "@executor-js/sdk/core";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { SqlClient } from "effect/sql";
import { OrganizationEmailsInput } from "../contracts/organization-emails.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import {
  organizationEmailsFor,
  sendOrganizationEmails,
} from "../implementation/organization-emails-run.ts";
import { createOnce } from "./create-once.ts";
import { cloudEmail } from "./email.ts";
import { cloudEncryptionKey } from "./secrets.ts";
import { cloudHosts } from "./stage.ts";

const retries = { limit: 5, delay: "30 seconds", backoff: "exponential" } as const;

interface OrganizationNames {
  readonly sealName: (
    organization: OrganizationId,
  ) => (name: string) => Effect.Effect<string, unknown>;
  readonly openName: (
    organization: OrganizationId,
  ) => (sealed: string) => Effect.Effect<string, unknown>;
}

// external: Cloudflare shows and keeps a run's input for weeks, and the last email needs the name once its row is erased.
export const organizationNames = Effect.gen(function* () {
  const encryptionKey = yield* cloudEncryptionKey.pipe(Effect.orDie);
  const environment = yield* Cloudflare.WorkerEnvironment;
  const encryption = encryptionKey.pipe(
    Effect.provideService(Cloudflare.WorkerEnvironment, environment),
    Effect.flatMap((key) => aesGcmCredentials(key, crypto)),
  );
  const sealedFor = (organization: OrganizationId) =>
    WorkflowRunId.make(`organization-emails:${organization}`);
  return {
    sealName: (organization) => (name) =>
      Effect.gen(function* () {
        const { encrypt } = yield* encryption;
        const sealed = yield* encrypt(sealedFor(organization), Redacted.make({ name }));
        return Base64.encode(sealed);
      }),
    openName: (organization) => (sealed) =>
      Effect.gen(function* () {
        const { decrypt } = yield* encryption;
        const bytes = yield* Effect.fromResult(Base64.decode(sealed));
        const opened = yield* decrypt(sealedFor(organization), Redacted.make(bytes));
        return (yield* Schema.decodeUnknownEffect(Named)(Redacted.value(opened))).name;
      }),
  } satisfies OrganizationNames;
});

const Named = Schema.Struct({ name: Schema.String });

export class OrganizationEmailsWorkflow extends Cloudflare.Workflow<OrganizationEmailsWorkflow>()(
  "OrganizationEmails",
  Effect.gen(function* () {
    const { organization: send } = yield* cloudEmail.pipe(Effect.orDie);
    const { browser } = yield* cloudHosts.pipe(Effect.orDie);
    const database = yield* GroupDatabase;
    const { openName } = yield* organizationNames;
    const reportErrors = yield* cloudSentry;
    return (input: unknown) =>
      Effect.gen(function* () {
        const request = yield* Schema.decodeUnknownEffect(OrganizationEmailsInput)(input);
        yield* sendOrganizationEmails(request, {
          send,
          openName: openName(request.organization),
          profile: `${browser}/account/profile`,
          sleep: Cloudflare.Workflows.sleep,
          step: (name, work) =>
            Cloudflare.Workflows.task(
              name,
              Effect.gen(function* () {
                return yield* work.pipe(
                  Effect.provideService(SqlClient.SqlClient, yield* database),
                );
              }).pipe(
                Effect.scoped,
                Effect.withSpan("organization.email.step", {
                  attributes: {
                    "executor.organization.id": request.organization,
                    "executor.organization.email": name,
                  },
                }),
              ),
              { retries },
            ),
        });
      }).pipe(reportErrors, Effect.orDie);
  }),
) {}

export const startOrganizationEmails =
  (
    workflow: Pick<Effect.Success<typeof OrganizationEmailsWorkflow>, "create" | "get">,
    { sealName }: Pick<OrganizationNames, "sealName">,
  ) =>
  (organization: OrganizationId, instance: string) =>
    Effect.gen(function* () {
      const sql = yield* Effect.flatten(GroupDatabase);
      const params = yield* organizationEmailsFor(
        organization,
        instance,
        sealName(organization),
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      if (params !== null) yield* createOnce(workflow, { id: `${instance}-emails`, params });
    });
