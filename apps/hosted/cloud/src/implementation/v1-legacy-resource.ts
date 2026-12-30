import { legacyMcpTarget, type ResourceOrigins } from "@executor-js/mcp-auth";
import { APIError } from "better-auth/api";
import { Effect, Option } from "effect";
import { legacyToolkitCopy, resolvePath } from "./v1-legacy-mcp.ts";

export const resolveLegacyResource = (
  origins: ResourceOrigins,
  input: {
    readonly userId: string;
    readonly resource: string;
    readonly organization: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const legacy = legacyMcpTarget(origins, input.resource);
    if (legacy === undefined) return yield* Effect.fail(new APIError("BAD_REQUEST"));
    const resolved = yield* resolvePath(legacy.path);
    if (Option.isNone(resolved))
      return yield* Effect.fail(
        new APIError("NOT_FOUND", {
          message: "This Executor v1 URL names nothing that moved to Executor.",
        }),
      );
    const selected = resolved.value.organization;
    const organization = Option.isSome(selected) ? selected.value.v2 : input.organization;
    if (organization === undefined)
      return yield* Effect.fail(
        new APIError("BAD_REQUEST", { message: "Choose an organization." }),
      );
    if (legacy.path.toolkit === undefined) return { organization };
    const copy = yield* legacyToolkitCopy({
      v1Organization: Option.getOrNull(Option.map(selected, (found) => found.v1)),
      v2Organization: organization,
      toolkit: legacy.path.toolkit,
      user: input.userId,
    });
    if (Option.isNone(copy))
      return yield* Effect.fail(
        new APIError("FORBIDDEN", {
          message: "You have no copy of this toolkit in that organization.",
        }),
      );
    return { organization, connection: copy.value };
  }).pipe(
    Effect.catchTags({
      SqlError: () => Effect.fail(new APIError("SERVICE_UNAVAILABLE")),
      SchemaError: () => Effect.fail(new APIError("SERVICE_UNAVAILABLE")),
    }),
  );
