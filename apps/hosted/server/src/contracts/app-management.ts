import { AppIdentity, appManagementApi, frameworkApi } from "@executor-js/app-management/contracts";
import { HttpApiMiddleware } from "effect/http-api";
import { organizationRequestErrors } from "./organization.ts";

export class HostedAppAccess extends HttpApiMiddleware.Service<
  HostedAppAccess,
  { provides: AppIdentity }
>()("hosted/AppAccess", {
  error: organizationRequestErrors,
}) {}
export const HostedAppManagementApi = appManagementApi(
  "/api/organizations/:organization",
  HostedAppAccess,
);
export const HostedFrameworkApi = frameworkApi("/api/organizations/:organization", HostedAppAccess);
