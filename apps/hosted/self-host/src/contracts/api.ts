import { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
import { HostedAppUi } from "@executor-js/hosted-server/app-ui/contracts";
import { HostedApi, hostedApiDocument } from "@executor-js/hosted-server/contracts";
import { HostedOrganizationArchive } from "@executor-js/hosted-server/organization-archive";
import { RequireOrganization } from "@executor-js/hosted-server/organization";
import { RequestRejection, withNewFormatDeployNote, withoutAnswers } from "@executor-js/sdk/core";
import { HttpApi, OpenApi } from "effect/http-api";

export const ExecutorSelfHostApi = HostedApi.add(HostedAppUi, HostedOrganizationArchive)
  .middleware(RequestRejection)
  .annotate(OpenApi.Title, "Executor Self-host");

const DocumentedRecordsApi = HttpApi.make("hosted-records")
  .add(HostedRecordsApi.groups.appRuns.middleware(RequireOrganization))
  .add(HostedRecordsApi.groups.appRecords.middleware(RequireOrganization))
  .middleware(RequestRejection);

const ExecutorSelfHostDocumentedApi = ExecutorSelfHostApi.addHttpApi(DocumentedRecordsApi);

export const executorSelfHostApiDocument = (origin: string, appsPlatform: boolean) =>
  appsPlatform
    ? withNewFormatDeployNote(
        hostedApiDocument(ExecutorSelfHostDocumentedApi, origin, "executor-hosted"),
      )
    : withoutAnswers(hostedApiDocument(ExecutorSelfHostApi, origin, "executor-hosted"), [
        "DeployLimitReached",
      ]);
