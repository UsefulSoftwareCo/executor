import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { Schema } from "effect";
import { AuthenticationUnavailable, Unauthorized } from "./auth.ts";
import { OrganizationForbidden, OrganizationId, OrganizationRole } from "./organization.ts";

export const HostedContext = HttpApiGroup.make("context").add(
  HttpApiEndpoint.get("get", "/api/context", {
    success: Schema.Struct({
      organization: OrganizationId,
      slug: Schema.NonEmptyString,
      role: OrganizationRole,
      gitOrigins: Schema.NonEmptyArray(Schema.String),
    }),
    error: [Unauthorized, OrganizationForbidden, AuthenticationUnavailable],
  }).annotate(OpenApi.Override, { security: [{ oauth: ["executor"] }, { mcp: ["mcp"] }] }),
  HttpApiEndpoint.get("identity", "/api/context/identity", {
    success: Schema.Struct({
      userId: Schema.NonEmptyString,
      email: Schema.String,
      organization: OrganizationId,
      slug: Schema.NonEmptyString,
    }),
    error: [Unauthorized, OrganizationForbidden, AuthenticationUnavailable],
  })
    .annotate(
      OpenApi.Description,
      "Read the user and organization that authorized this OAuth client.",
    )
    .annotate(OpenApi.Override, { security: [{ oauth: ["executor"] }] }),
  HttpApiEndpoint.post("revoke", "/api/context/revoke", {
    success: Schema.Void,
    error: [Unauthorized, OrganizationForbidden, AuthenticationUnavailable],
  })
    .annotate(
      OpenApi.Description,
      "Sign this client out: revoke the OAuth grant the access token belongs to, with its access and refresh tokens and the app sessions opened with it. API keys are refused; revoke them on the Tokens page.",
    )
    .annotate(OpenApi.Override, { security: [{ oauth: ["executor"] }] }),
);
