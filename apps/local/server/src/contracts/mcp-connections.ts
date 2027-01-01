import {
  AccountNotFound,
  AccountSelectionInvalid,
  AppNotFound,
  NewFormatAppAccounts,
  StorageError,
} from "@executor-js/sdk/core";
import {
  Connection,
  ConnectionAccessInvalid,
  ConnectionId,
  ConnectionIdTaken,
  ConnectionInput,
  ConnectionName,
  ConnectionNotFound,
} from "@executor-js/mcp-auth/connections";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AuthStorageError } from "./auth.ts";

const path = "/dashboard/api/mcp/connections";
const connection = { connection: ConnectionId };
export const LocalConnectionView = Schema.Struct({ ...Connection.fields, url: Schema.String });
export type LocalConnectionView = typeof LocalConnectionView.Type;
const saveErrors = [
  AuthStorageError,
  ConnectionAccessInvalid,
  StorageError,
  AppNotFound,
  AccountNotFound,
  AccountSelectionInvalid,
  NewFormatAppAccounts,
] as const;
export const DashboardMcpConnections = HttpApiGroup.make("mcpConnections")
  .add(
    HttpApiEndpoint.get("list", path, {
      success: Schema.Array(LocalConnectionView),
      error: AuthStorageError,
    }),
  )
  .add(
    HttpApiEndpoint.get("get", `${path}/:connection`, {
      params: connection,
      success: LocalConnectionView,
      error: [AuthStorageError, ConnectionNotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", path, {
      payload: ConnectionInput,
      success: LocalConnectionView,
      error: [...saveErrors, ConnectionIdTaken],
    }),
  )
  .add(
    HttpApiEndpoint.put("update", `${path}/:connection`, {
      params: connection,
      payload: Schema.Struct({
        name: ConnectionName,
        apps: ConnectionInput.fields.apps,
        toolMode: ConnectionInput.fields.toolMode,
      }),
      success: LocalConnectionView,
      error: [...saveErrors, ConnectionNotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post("revoke", `${path}/:connection/revoke`, {
      params: connection,
      success: Schema.Void,
      error: [AuthStorageError, ConnectionNotFound],
    }),
  );
