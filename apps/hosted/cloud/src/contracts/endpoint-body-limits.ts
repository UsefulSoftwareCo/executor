import type { ByteSize } from "effect";
import type { HttpApiEndpoint } from "effect/http-api";
import { ExecutorCloudApi } from "./api.ts";
import { requestBodyLimits } from "@executor-js/utils/request-body";

const groups = ExecutorCloudApi.groups;

export const raisedBodyLimits: ReadonlyMap<HttpApiEndpoint.Constraint, ByteSize.ByteSize> = new Map<
  HttpApiEndpoint.Constraint,
  ByteSize.ByteSize
>([
  [groups.apps.endpoints.deploy, requestBodyLimits.source],
  [groups.appManagement.endpoints.create, requestBodyLimits.source],
  [groups.appManagement.endpoints.commit, requestBodyLimits.source],
  [groups.appManagement.endpoints.deploy, requestBodyLimits.source],
  [groups.tools.endpoints.call, requestBodyLimits.toolInput],
  [groups.tools.endpoints.run, requestBodyLimits.toolInput],
  [groups.workflows.endpoints.start, requestBodyLimits.appInput],
  [groups.appData.endpoints.query, requestBodyLimits.appInput],
  [groups.appData.endpoints.mutate, requestBodyLimits.appInput],
  [groups.appData.endpoints.subscribe, requestBodyLimits.appInput],
]);
