import { Effect, Schema } from "effect";
import { PreviewFailed } from "../../contracts/preview.ts";
import { runChecked } from "./run.ts";

const Status = Schema.Struct({
  Self: Schema.Struct({
    DNSName: Schema.String,
    UserID: Schema.Number,
    Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  User: Schema.Record(
    Schema.String,
    Schema.Struct({ ID: Schema.Number, LoginName: Schema.String }),
  ),
});

const Handler = Schema.Struct({ Proxy: Schema.optional(Schema.String) });
const ServeConfig = Schema.Struct({
  TCP: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  Web: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({ Handlers: Schema.Record(Schema.String, Handler) }),
    ),
  ),
  AllowFunnel: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
});

const decode =
  <S extends Schema.Top>(schema: S, step: string) =>
  (text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new PreviewFailed({ step, detail: "unexpected output" })),
    );

export interface Tailnet {
  readonly hostname: string;
  readonly owner: string;
}

export const tailnet = Effect.gen(function* () {
  const result = yield* runChecked("tailscale status", "tailscale", ["status", "--json"]);
  const status = yield* decode(Status, "tailscale status")(result.stdout);
  if (status.Self.Tags !== undefined && status.Self.Tags !== null && status.Self.Tags.length > 0)
    return yield* new PreviewFailed({
      step: "tailscale status",
      detail: "this machine is a tagged device, so no owner login can be derived from it",
    });
  const owner = Object.values(status.User).find((user) => user.ID === status.Self.UserID);
  if (owner === undefined)
    return yield* new PreviewFailed({
      step: "tailscale status",
      detail: "the machine's user is missing from the status",
    });
  return {
    hostname: status.Self.DNSName.replace(/\.$/u, ""),
    owner: owner.LoginName,
  } satisfies Tailnet;
});

export interface ServeEntry {
  readonly port: number;
  readonly proxy: string | undefined;
  readonly funnel: boolean;
}

export const serveEntries = Effect.gen(function* () {
  const result = yield* runChecked("tailscale serve status", "tailscale", [
    "serve",
    "status",
    "--json",
  ]);
  const text = result.stdout.trim() === "" ? "{}" : result.stdout;
  const config = yield* decode(ServeConfig, "tailscale serve status")(text);
  const ports = new Set(Object.keys(config.TCP ?? {}).map(Number));
  return [...ports].map((port) => {
    const web = Object.entries(config.Web ?? {}).find(([host]) => host.endsWith(`:${port}`));
    return {
      port,
      proxy: web?.[1].Handlers["/"]?.Proxy,
      funnel: Object.entries(config.AllowFunnel ?? {}).some(
        ([host, on]) => on && host.endsWith(`:${port}`),
      ),
    } satisfies ServeEntry;
  });
});

export const serveAdd = (port: number, target: string) =>
  runChecked(`tailscale serve add ${port}`, "tailscale", [
    "serve",
    "--bg",
    "--yes",
    `--https=${port}`,
    target,
  ]);

export const serveRemove = (port: number) =>
  runChecked(`tailscale serve off ${port}`, "tailscale", [
    "serve",
    "--yes",
    `--https=${port}`,
    "off",
  ]);
