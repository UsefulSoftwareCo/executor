import { RequestInvalid, StorageError } from "@executor-js/sdk/core";
import {
  ToolCallFilters,
  ToolCallPage,
  ToolCallQuery,
  ToolCallRange,
} from "@executor-js/sdk/tool-call-log";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

const path = "/dashboard/api/tool-calls";
export const DashboardToolCalls = HttpApiGroup.make("toolCalls")
  .add(
    HttpApiEndpoint.get("list", path, {
      query: ToolCallQuery,
      success: ToolCallPage,
      error: [StorageError, RequestInvalid],
    }),
  )
  .add(
    HttpApiEndpoint.get("filters", `${path}/filters`, {
      query: Schema.Struct({ range: Schema.optional(ToolCallRange) }),
      success: ToolCallFilters,
      error: [StorageError],
    }),
  );
