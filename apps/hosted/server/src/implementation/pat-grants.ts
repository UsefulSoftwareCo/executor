import { ApprovalMode, ConnectionId, GrantId, ToolMode, type Grant } from "@executor-js/mcp-auth";
import { Option, Schema } from "effect";
import { ApiKeyId } from "../contracts/api-keys.ts";
import { OrganizationId } from "../contracts/organization.ts";

export const PatGrant = Schema.Struct({
  token: ApiKeyId,
  organization: OrganizationId,
  mode: ApprovalMode,
  connection: Schema.optionalKey(ConnectionId),
  toolMode: Schema.optionalKey(ToolMode),
});
export const patGrantPrefix = "pat:";
export const patGrantOf = (id: string) =>
  id.startsWith(patGrantPrefix)
    ? Schema.decodeUnknownOption(Schema.fromJsonString(PatGrant))(
        (() => {
          try {
            return decodeURIComponent(id.slice(patGrantPrefix.length));
          } catch {
            return "";
          }
        })(),
      )
    : Option.none();
export const patGrantId = (value: typeof PatGrant.Type) =>
  GrantId.make(patGrantPrefix + encodeURIComponent(JSON.stringify(value)));
export const patGrant = (input: {
  readonly token: typeof ApiKeyId.Type;
  readonly organization: OrganizationId;
  readonly mode: ApprovalMode;
  readonly toolMode?: ToolMode | undefined;
}): Grant => {
  const tools = input.toolMode === undefined ? {} : { toolMode: input.toolMode };
  return {
    id: patGrantId({
      token: input.token,
      organization: input.organization,
      mode: input.mode,
      ...tools,
    }),
    policy: { kind: "all" },
    target: { kind: "mcp", mode: input.mode, ...tools },
  };
};
