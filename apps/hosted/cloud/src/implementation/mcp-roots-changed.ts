import { Option, Schema } from "effect";

const versionKey = "io.modelcontextprotocol/protocolVersion";
const capabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
const method = "notifications/roots/list_changed";

const Notice = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  method: Schema.Literal(method),
  id: Schema.optionalKey(Schema.Never),
  params: Schema.optionalKey(
    Schema.Struct({
      _meta: Schema.optionalKey(
        Schema.Union([
          Schema.Struct({
            [versionKey]: Schema.String,
            "io.modelcontextprotocol/clientInfo": Schema.Struct({
              name: Schema.String,
              version: Schema.String,
            }),
            [capabilitiesKey]: Schema.Record(
              Schema.String,
              Schema.Record(Schema.String, Schema.Unknown),
            ),
          }),
          Schema.Struct({
            [versionKey]: Schema.String,
            [capabilitiesKey]: Schema.optionalKey(Schema.Never),
          }),
          Schema.Struct({ [versionKey]: Schema.optionalKey(Schema.Never) }),
        ]),
      ),
    }),
  ),
});

export interface RootsNotice {
  readonly version: string | undefined;
  readonly capabilities: boolean;
}

export const rootsNotice = (message: Option.Option<unknown>): RootsNotice | undefined =>
  Option.getOrUndefined(
    Option.map(Option.flatMap(message, Schema.decodeUnknownOption(Notice)), ({ params }) => {
      const meta = params?._meta;
      return {
        version: meta?.[versionKey],
        capabilities: meta !== undefined && capabilitiesKey in meta,
      };
    }),
  );

const statelessVersion = "2026-07-28";
const nativeVersions = ["2025-11-25", "2025-06-18"];
const versions = [statelessVersion, ...nativeVersions, "2025-03-26"];

export const rootsRefusal = (
  notice: RootsNotice,
  header: string | undefined,
  methodHeader: string | undefined,
  mode: string,
): Readonly<Record<string, unknown>> | undefined => {
  const supported = mode === "native" ? nativeVersions : versions;
  const served = header === undefined || supported.includes(header);
  if (notice.version !== undefined) {
    if (!served || header !== statelessVersion || notice.version !== header) return undefined;
    if (!notice.capabilities)
      return { code: -32602, message: `${capabilitiesKey} request metadata is required` };
    return methodHeader === method
      ? undefined
      : { code: -32020, message: "Mcp-Method header does not match request method" };
  }
  if (!served)
    return {
      code: -32022,
      message: `Unsupported protocol version '${header}'; supported versions: ${supported.join(", ")}`,
      data: { supported, requested: header },
    };
  return header === statelessVersion
    ? { code: -32602, message: "Required request metadata is missing" }
    : {
        code: -32600,
        message: "MCP-Session-Id header is required; send initialize to start a session",
        _tag: "InvalidRequest",
      };
};
