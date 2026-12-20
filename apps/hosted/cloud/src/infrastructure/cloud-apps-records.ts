import { appRecordsHandlers } from "@executor-js/apps-host/portable";
import { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";
import { HostedExecutor } from "@executor-js/hosted-server";
import {
  hostedOrganizationRequests,
  hostedRecordsReaders,
} from "@executor-js/hosted-server/apps-host";
import { requestRejections } from "@executor-js/sdk/core";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

export const cloudAppsRecords = HttpApiBuilder.layer(HostedRecordsApi).pipe(
  Layer.provide(appRecordsHandlers(Effect.flatten(HostedExecutor), hostedRecordsReaders).hosted),
  Layer.provide(hostedOrganizationRequests.layer),
  Layer.provide(requestRejections),
);
