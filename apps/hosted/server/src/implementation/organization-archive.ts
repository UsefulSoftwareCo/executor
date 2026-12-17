import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { StorageError } from "@executor-js/sdk/core";
import {
  HostedOrganizationArchiveApi,
  OrganizationArchiveState,
} from "../contracts/organization-archive.ts";
import { OrganizationForbidden } from "../contracts/organization.ts";
import { requireOrganizationOwner } from "./access.ts";
import { audited } from "./security-audit.ts";
import { policyDatabase } from "./resource-policy.ts";

const Stored = Schema.Struct({
  id: OrganizationArchiveState.fields.organization,
  archivedAt: Schema.NullOr(Schema.Union([Schema.Date, Schema.DateFromString])),
});

export const setOrganizationArchived = (archived: boolean) =>
  Effect.gen(function* () {
    const current = yield* requireOrganizationOwner;
    const sql = yield* policyDatabase;
    const rows = archived
      ? yield* sql`update organization set "archivedAt" = coalesce("archivedAt", now())
          where id = ${current.organization} returning id, "archivedAt"`
      : yield* sql`update organization set "archivedAt" = null
          where id = ${current.organization} returning id, "archivedAt"`;
    const stored = yield* Schema.decodeUnknownEffect(Schema.Array(Stored))(rows);
    const [row] = stored;
    if (stored.length !== 1 || row === undefined) return yield* new OrganizationForbidden();
    return { organization: row.id, archivedAt: row.archivedAt };
  }).pipe(
    Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
  );

export const hostedOrganizationArchiveHandlers = HttpApiBuilder.group(
  HostedOrganizationArchiveApi,
  "organizationArchive",
  (handlers) =>
    Effect.succeed(
      handlers
        .handle("archive", () =>
          setOrganizationArchived(true).pipe(
            audited("organization.archive", {
              kind: "organization",
              id: (state) => state.organization,
            }),
          ),
        )
        .handle("unarchive", () =>
          setOrganizationArchived(false).pipe(
            audited("organization.unarchive", {
              kind: "organization",
              id: (state) => state.organization,
            }),
          ),
        ),
    ),
);
