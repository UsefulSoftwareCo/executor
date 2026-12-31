import { layerWithBatches } from "@executor-js/dashboard-start/batch-host";
import { isolateListingRoom, withSourceRoom, withSourceDownload } from "@executor-js/sdk/core";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { isolateDeclarations } from "../infrastructure/isolate-memory.ts";

export const cloudApiRoutes = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
  room = isolateDeclarations.room,
) =>
  layerWithBatches(api, (handler) =>
    handler.pipe(
      withSourceDownload,
      withSourceRoom(room, { ...isolateListingRoom, waitMillis: 240_000 }),
    ),
  );
