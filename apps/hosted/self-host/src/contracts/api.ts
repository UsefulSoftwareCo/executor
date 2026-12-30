import { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
import { HostedAppUi } from "@executor-js/hosted-server/app-ui/contracts";
import { HostedApi, hostedApiDocument } from "@executor-js/hosted-server/contracts";
import { hostOnlyCookiePrefix } from "@executor-js/hosted-server/browser/contracts";
import { RequireOrganization } from "@executor-js/hosted-server/organization";
import { RequestRejection, withNewFormatDeployNote, withoutAnswers } from "@executor-js/sdk/core";
import { HttpApi, OpenApi } from "effect/http-api";

export const ExecutorSelfHostApi = HostedApi.add(HostedAppUi)
  .middleware(RequestRejection)
  .annotate(OpenApi.Title, "Executor Self-host");

const DocumentedRecordsApi = HttpApi.make("hosted-records")
  .add(HostedRecordsApi.groups.appRuns.middleware(RequireOrganization))
  .add(HostedRecordsApi.groups.appRecords.middleware(RequireOrganization))
  .middleware(RequestRejection);

const ExecutorSelfHostDocumentedApi = ExecutorSelfHostApi.addHttpApi(DocumentedRecordsApi);

const cookiePrefix = (origin: string) => hostOnlyCookiePrefix(origin, "executor-hosted");

export const executorSelfHostApiDocument = (origin: string, appsPlatform: boolean) =>
  appsPlatform
    ? withNewFormatDeployNote(
        hostedApiDocument(ExecutorSelfHostDocumentedApi, origin, cookiePrefix(origin)),
      )
    : withoutAnswers(hostedApiDocument(ExecutorSelfHostApi, origin, cookiePrefix(origin)), [
        "DeployLimitReached",
      ]);
