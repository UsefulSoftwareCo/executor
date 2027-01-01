import { billingHandlers } from "./billing.ts";
import { onboardingHandlers } from "./onboarding-handlers.ts";
import { heldOrganizationHandlers, organizationRemovalHandlers } from "./organization-removal.ts";
import { userRemovalHandlers } from "./user-removal.ts";
import {
  hostedApiDocumentRoute,
  hostedHandlers,
  type LazyHostedApiDocument,
} from "@executor-js/hosted-server";
import { requestRejections } from "@executor-js/sdk/core";
import { cloudApiRoutes } from "./api-routes.ts";
import { Layer } from "effect";
import { layerFixedBuildHeader } from "@executor-js/dashboard-start/build-header";
import { ExecutorCloudApi } from "../contracts/api.ts";

export const cloudApi = (document: LazyHostedApiDocument, build: string) =>
  Layer.mergeAll(
    cloudApiRoutes(ExecutorCloudApi),
    hostedApiDocumentRoute(document),
    layerFixedBuildHeader(build),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        hostedHandlers,
        Layer.mergeAll(
          billingHandlers,
          onboardingHandlers,
          organizationRemovalHandlers,
          heldOrganizationHandlers,
          userRemovalHandlers,
        ).pipe(Layer.provide(requestRejections)),
      ),
    ),
  );
