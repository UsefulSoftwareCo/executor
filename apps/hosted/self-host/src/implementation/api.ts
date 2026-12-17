import {
  hostedApiDocumentRoute,
  hostedHandlers,
  hostedOrganizationArchiveHandlers,
  type LazyHostedApiDocument,
} from "@executor-js/hosted-server";
import { requestRejections } from "@executor-js/sdk/core";
import { Layer } from "effect";
import { layerWithBatches } from "@executor-js/dashboard-start/batch-host";
import { layerBuildHeader } from "@executor-js/dashboard-start/build-header";
import { ExecutorSelfHostApi } from "../contracts/api.ts";

export const selfHostApi = (document: LazyHostedApiDocument) =>
  Layer.mergeAll(
    layerWithBatches(ExecutorSelfHostApi),
    hostedApiDocumentRoute(document),
    layerBuildHeader,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        hostedHandlers,
        hostedOrganizationArchiveHandlers.pipe(Layer.provide(requestRejections)),
      ),
    ),
  );
