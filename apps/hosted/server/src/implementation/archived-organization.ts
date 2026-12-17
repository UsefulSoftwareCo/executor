import type { GenericEndpointContext } from "@better-auth/core";
import { authCall } from "@executor-js/mcp-auth/oauth";
import { APIError } from "better-auth/api";
import { Effect, Schema } from "effect";
import type { OrganizationId } from "../contracts/organization.ts";

const ArchiveState = Schema.Struct({
  name: Schema.String,
  archivedAt: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
});

export const refuseArchivedOrganization = (
  context: GenericEndpointContext["context"],
  organization: OrganizationId | string,
  kind: "new" | "existing",
) =>
  authCall(() =>
    context.adapter.findOne({
      model: "organization",
      where: [{ field: "id", value: organization }],
      select: ["name", "archivedAt"],
    }),
  ).pipe(
    Effect.flatMap((row) =>
      Schema.decodeUnknownEffect(ArchiveState)(row).pipe(
        Effect.mapError(
          () => new APIError("FORBIDDEN", { message: "This organization is not available." }),
        ),
      ),
    ),
    Effect.flatMap(({ name, archivedAt }) =>
      archivedAt === undefined || archivedAt === null
        ? Effect.void
        : Effect.fail(
            new APIError("FORBIDDEN", {
              message:
                kind === "new"
                  ? `The organization "${name}" is archived and does not accept new agent connections. Ask an organization owner to unarchive it, or use another organization.`
                  : `The organization "${name}" is archived, so its agent connections are suspended. Ask an organization owner to unarchive it.`,
            }),
          ),
    ),
  );
