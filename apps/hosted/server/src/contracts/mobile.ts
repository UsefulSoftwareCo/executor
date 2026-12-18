import { RequestRejection } from "@executor-js/sdk/contracts";
import { HttpApi } from "effect/http-api";
import { HostedAppUi } from "./app-ui.ts";
import { HostedContext } from "./context.ts";
import { HostedOrganization } from "./organization.ts";
import { HostedSchedules } from "./schedules.ts";

export const HostedMobileApi = HttpApi.make("executor-hosted")
  .add(HostedContext, HostedOrganization, HostedAppUi, HostedSchedules)
  .middleware(RequestRejection);
