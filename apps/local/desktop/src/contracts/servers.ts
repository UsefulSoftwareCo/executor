import { Schema, Struct } from "effect";
import { AccountKey, DesktopId } from "./installed-apps.ts";

export const cloudDashboardOrigin = "https://app.executor.sh";
export const cloudOriginVariable = "EXECUTOR_DESKTOP_CLOUD_ORIGIN";
export const desktopClientName = "Executor desktop";
export const desktopScope = "desktop offline_access";
export const serversFileName = "servers.json";
export const preferencesFileName = "desktop-accounts.json";

export const HostedKind = Schema.Literals(["self-host", "cloud"]);
export type HostedKind = typeof HostedKind.Type;

export const ServerEndpoints = Schema.Struct({
  resource: Schema.String,
  api: Schema.String,
  token: Schema.String,
  revocation: Schema.NullOr(Schema.String),
  clientId: Schema.String,
});
export type ServerEndpoints = typeof ServerEndpoints.Type;

const hostedFields = {
  serverId: DesktopId,
  kind: HostedKind,
  origin: Schema.String,
  organizationId: DesktopId,
  organizationSlug: Schema.String,
  label: Schema.String,
  account: Schema.Struct({ id: Schema.String, email: Schema.String }),
  partition: Schema.String.check(Schema.isUUID()),
  state: Schema.Literals(["signed-in", "sign-in-again"]),
  endpoints: ServerEndpoints,
  sealedRefreshToken: Schema.NullOr(Schema.String),
};

export const HostedServer = Schema.Struct({
  ...hostedFields,
  keyScope: Schema.Literals(["team", "account"]),
});
export type HostedServer = typeof HostedServer.Type;

export const accountKey = (record: HostedServer): AccountKey => {
  const team = `${record.serverId}.${record.organizationId}`;
  return record.keyScope === "team" ? team : `${team}.${record.partition}`;
};

interface HostedUser {
  readonly serverId: string;
  readonly organizationId: string;
  readonly userId: string;
}

export interface SignInExpectation extends HostedUser {
  readonly key: AccountKey;
}

const matches = (record: HostedServer, user: HostedUser) =>
  record.serverId === user.serverId &&
  record.organizationId === user.organizationId &&
  record.account.id === user.userId;

export const signInTarget = (
  records: Iterable<HostedServer>,
  user: HostedUser,
  expected: SignInExpectation | undefined,
) => {
  for (const record of records) {
    if (!matches(record, user)) continue;
    if (
      expected !== undefined &&
      (accountKey(record) !== expected.key || !matches(record, expected))
    )
      return "refused";
    return record;
  }
  return expected === undefined ? "new" : "refused";
};

const SavedServers = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(2),
    accounts: Schema.Array(Schema.Struct(hostedFields)),
  }),
  Schema.Struct({ version: Schema.Literal(3), accounts: Schema.Array(HostedServer) }),
]);

export const storedAccounts = (file: typeof SavedServers.Type): ReadonlyArray<HostedServer> =>
  file.version === 2
    ? file.accounts.map((record) => ({ ...record, keyScope: "team" }))
    : file.accounts;

export const ServersFile = SavedServers.check(
  Schema.makeFilter((file) => {
    const accounts = storedAccounts(file);
    const unique = (key: (record: HostedServer) => string) =>
      new Set(accounts.map(key)).size === accounts.length;
    return (
      unique(accountKey) &&
      unique((record) => record.partition) &&
      unique((record) =>
        JSON.stringify([record.serverId, record.organizationId, record.account.id]),
      )
    );
  }),
);
export type ServersFile = typeof ServersFile.Type;

export const serversForSave = (accounts: ReadonlyArray<HostedServer>): ServersFile =>
  accounts.some((record) => record.keyScope === "account")
    ? { version: 3, accounts }
    : { version: 2, accounts: accounts.map(Struct.omit(["keyScope"])) };

export const AccountPreferences = Schema.Struct({
  version: Schema.Literal(1),
  local: Schema.Boolean,
  lastUsed: Schema.NullOr(AccountKey),
});
export type AccountPreferences = typeof AccountPreferences.Type;

export const ServerOrigins = Schema.Struct({
  dashboard: Schema.String,
  api: Schema.String,
  auth: Schema.String,
});
export type ServerOrigins = typeof ServerOrigins.Type;

export const HostedIdentity = Schema.Struct({
  serverId: DesktopId,
  kind: Schema.Literals(["local", "self-host", "cloud"]),
  origins: Schema.optionalKey(ServerOrigins),
});

export const ProtectedResource = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.NonEmptyArray(Schema.String),
});

export const AuthorizationServer = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.String,
  revocation_endpoint: Schema.optionalKey(Schema.String),
});

export const endpointsOnAuthOrigin = (
  metadata: typeof AuthorizationServer.Type,
  origins: ServerOrigins,
) =>
  [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
    ...(metadata.revocation_endpoint === undefined ? [] : [metadata.revocation_endpoint]),
  ].every((endpoint) => URL.parse(endpoint)?.origin === origins.auth);

export const RegisteredClient = Schema.Struct({ client_id: Schema.NonEmptyString });

export const TokenResponse = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: Schema.optionalKey(Schema.Number),
});

export const SessionLink = Schema.Struct({ url: Schema.String, expiresAt: Schema.String });

export const DashboardSession = Schema.NullOr(
  Schema.Struct({ user: Schema.Struct({ id: Schema.String }) }),
);

export const AppLocation = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    url: Schema.String,
    name: Schema.String,
    icon: Schema.Boolean,
    menuBar: Schema.Boolean,
  }),
  Schema.Struct({ status: Schema.Literals(["unavailable", "pending", "failed"]) }),
]);

export const DesktopAccount = Schema.Struct({
  user: Schema.Struct({ id: Schema.NonEmptyString, email: Schema.String }),
  organization: Schema.Struct({ id: DesktopId, slug: Schema.String, name: Schema.String }),
});

export class ServerRefused extends Schema.TaggedError<ServerRefused>()("ServerRefused", {
  message: Schema.String,
}) {}
export class SignInAgain extends Schema.TaggedError<SignInAgain>()("SignInAgain", {}) {}
export class RecordChanged extends Schema.TaggedError<RecordChanged>()("RecordChanged", {}) {}

export const hostedServerId = (serverId: string) =>
  HostedKind.literals.some((kind) => serverId.startsWith(`${kind}-`));

export const serverOfAccount = (account: string) => account.split(".")[0] ?? account;

export const linkRequestHeaders = "x-executor-desktop-link: 1\n";

export const linkCookieName = (origin: string) =>
  new URL(origin).protocol === "https:" ? "__Host-executor-desktop-link" : "executor-desktop-link";
