import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RequestRejection, StorageError } from "@executor-js/sdk/core";
import { AuthenticationUnavailable, RequireBrowserSession } from "./auth.ts";
import {
  OrganizationForbidden,
  OrganizationId,
  OrganizationReference,
  RequireOrganization,
} from "./organization.ts";

export const OrganizationArchiveState = Schema.Struct({
  organization: OrganizationId,
  archivedAt: Schema.NullOr(Schema.Date),
});
export type OrganizationArchiveState = typeof OrganizationArchiveState.Type;

export const organizationArchiveSchema = {
  organization: {
    additionalFields: { archivedAt: { type: "date", required: false, input: false } },
  },
} as const;

const errors = [OrganizationForbidden, AuthenticationUnavailable, StorageError] as const;

export const HostedOrganizationArchive = HttpApiGroup.make("organizationArchive")
  .add(
    HttpApiEndpoint.put("archive", "/api/organizations/:organization/archive", {
      params: { organization: OrganizationReference },
      success: OrganizationArchiveState,
      error: errors,
    })
      .annotate(
        OpenApi.Description,
        "Archive an organization. Requires the owner role and a browser session. An archived organization refuses every agent connection (OAuth tokens, API keys, saved MCP connections) and new ones until it is unarchived; browser sessions still open it. Archiving an organization that is already archived changes nothing and keeps the original archivedAt.",
      )
      .middleware(RequireBrowserSession),
  )
  .add(
    HttpApiEndpoint.delete("unarchive", "/api/organizations/:organization/archive", {
      params: { organization: OrganizationReference },
      success: OrganizationArchiveState,
      error: errors,
    })
      .annotate(
        OpenApi.Description,
        "Unarchive an organization, restoring its agent connections. Requires the owner role and a browser session. Unarchiving an organization that is not archived changes nothing.",
      )
      .middleware(RequireBrowserSession),
  )
  .middleware(RequireOrganization);

export const HostedOrganizationArchiveApi = HttpApi.make("executor-hosted")
  .add(HostedOrganizationArchive)
  .middleware(RequestRejection);
