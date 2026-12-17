import { cloudSessionCookiePrefix } from "./browser.ts";
import { HostedAppUi } from "@executor-js/hosted-server/app-ui/contracts";
import { HostedApi, hostedApiDocument } from "@executor-js/hosted-server/contracts";
import {
  HostedOrganizationArchive,
  HostedOrganizationRemoval,
  HostedUserRemoval,
} from "@executor-js/hosted-server";
import { billingGroup } from "./billing.ts";
import { onboardingGroup } from "./onboarding.ts";
import { RequestRejection, withNewFormatDeployNote } from "@executor-js/sdk/core";
import { HttpApi, OpenApi } from "effect/http-api";
import { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
import { RequireOrganization } from "@executor-js/hosted-server/organization";

export const ExecutorCloudApi = HostedApi.add(HostedAppUi, billingGroup)
  .add(onboardingGroup)
  .add(HostedOrganizationArchive)
  .add(HostedOrganizationRemoval)
  .add(HostedUserRemoval)
  .middleware(RequestRejection)
  .annotate(OpenApi.Title, "Executor Cloud");

export const executorCloudApiDocument = (origin: string) =>
  withNewFormatDeployNote(
    hostedApiDocument(
      ExecutorCloudApi.addHttpApi(
        HttpApi.make("hosted-records")
          .add(HostedRecordsApi.groups.appRuns.middleware(RequireOrganization))
          .add(HostedRecordsApi.groups.appRecords.middleware(RequireOrganization))
          .middleware(RequestRejection),
      ),
      origin,
      cloudSessionCookiePrefix(origin),
    ),
  );
