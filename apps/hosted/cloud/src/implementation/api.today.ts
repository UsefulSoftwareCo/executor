import { billingHandlers } from "./billing.ts";
import { onboardingHandlers } from "./onboarding-handlers.ts";
import { organizationRemovalHandlers } from "./organization-removal.ts";
import { userRemovalHandlers } from "./user-removal.ts";
import {
  hostedApiDocumentRoute,
  hostedHandlers,
  hostedOrganizationArchiveHandlers,
  type LazyHostedApiDocument,
} from "@executor-js/hosted-server";
import { requestRejections } from "@executor-js/sdk/core";
import { Layer } from "effect";
import { layerWithBatches } from "@executor-js/dashboard-start/batch-host";
import { layerFixedBuildHeader } from "@executor-js/dashboard-start/build-header";
import { ExecutorCloudApi } from "../contracts/api.ts";

export const cloudApi = (document: LazyHostedApiDocument, build: string) =>
  Layer.mergeAll(
    layerWithBatches(ExecutorCloudApi),
    hostedApiDocumentRoute(document),
    layerFixedBuildHeader(build),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        hostedHandlers,
        Layer.mergeAll(
          billingHandlers,
          onboardingHandlers,
          hostedOrganizationArchiveHandlers,
          organizationRemovalHandlers,
          userRemovalHandlers,
        ).pipe(Layer.provide(requestRejections)),
      ),
    ),
  );
