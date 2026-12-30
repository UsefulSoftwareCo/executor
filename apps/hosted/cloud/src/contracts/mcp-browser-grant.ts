import {
  AuthenticationUnavailable,
  McpAccess,
  McpApprovalForbidden,
  McpUnauthorized,
} from "@executor-js/hosted-server";
import type { RpcCallError } from "alchemy/Rpc";
import { Schema, type Effect } from "effect";

export const McpBrowserGrantOutcome = Schema.Union([
  Schema.TaggedStruct("McpBrowserGranted", { access: McpAccess }),
  McpUnauthorized,
  McpApprovalForbidden,
  AuthenticationUnavailable,
]);

export type McpBrowserGrants = {
  readonly mcpBrowserGrant: (
    headers: ReadonlyArray<readonly [string, string]>,
    id: string,
    trace: Readonly<Record<string, string>>,
  ) => Effect.Effect<typeof McpBrowserGrantOutcome.Encoded, RpcCallError>;
};
