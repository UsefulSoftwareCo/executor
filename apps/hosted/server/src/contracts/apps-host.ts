import { HttpApi } from "effect/http-api";
import { RequestRejection } from "@executor-js/sdk/core";
import { appHostGroup } from "@executor-js/apps-host/contracts/app-host-api";
import { RequireOrganization } from "./organization.ts";

const organizationPrefix = "/api/organizations/:organization" as const;

export const HostedAppsHostApi = HttpApi.make("hosted-apps-host")
  .add(appHostGroup(organizationPrefix).middleware(RequireOrganization))
  .middleware(RequestRejection);
export { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
export {
  LocalAppPagesApi as AppPagesApi,
  PagesRefusal,
} from "@executor-js/apps-host/contracts/pages-api";
