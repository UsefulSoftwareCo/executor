import { homedir } from "node:os";
import type { AsyncEntry } from "@napi-rs/keyring";
import { lock } from "proper-lockfile";
import {
  Clock,
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schema,
} from "effect";
import { Hex } from "effect/encoding";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  AppClientError,
  HeaderVariableUnset,
  HostRequestFailed,
  LoginFailed,
  SignInStateInvalid,
  SignOutUnconfirmed,
  ToolInputInvalid,
} from "../client-error.ts";
import { parseUrl } from "@executor-js/utils/url";
import { HeaderEnv, headerEnvSetting } from "../contracts/header-env.ts";

/**
 * Credential-bearing traffic is permitted only over TLS or to loopback development hosts,
 * including `*.localhost` (RFC 6761), where a local Cloud serves its role hosts.
 */
export const RegistryOrigin = Schema.String.check(
  Schema.makeFilter((input) => {
    try {
      const url = new URL(input);
      return (
        url.origin === input &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" &&
            (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
              url.hostname.endsWith(".localhost"))))
      );
    } catch {
      return false;
    }
  }),
);
const Token = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  expires_in: Schema.Number,
});
const TokenError = Schema.Struct({ error: Schema.String });
const AppManagement = Schema.Struct({
  organization: Schema.String,
  gitOrigins: Schema.Array(Schema.String),
});
const ToolsSession = Schema.Struct({
  clientId: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAt: Schema.Number,
  resource: Schema.String,
  appManagement: Schema.optional(AppManagement),
  savedAt: Schema.optional(Schema.Number),
});
export type ToolsSession = typeof ToolsSession.Type;
const authError = () => new AppClientError({ reason: "authentication" });
const authDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(homedir(), ".local", "state", "executor", "auth");
});
const digest = (input: string) =>
  Effect.tryPromise({
    try: async () =>
      Hex.encode(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))),
      ),
    catch: authError,
  });
const retiredAppSignInService = "Executor Registry";
const toolsService = "Executor Tools";
const gitService = "Executor Registry Git";
const displayReachable = (platform: string) =>
  Effect.gen(function* () {
    const variable = (name: string) =>
      Config.String(name).pipe(Config.option, Config.map(Option.isSome));
    const remote = (yield* variable("SSH_CONNECTION")) || (yield* variable("SSH_TTY"));
    const display = (yield* variable("DISPLAY")) || (yield* variable("WAYLAND_DISPLAY"));
    return !remote && (platform !== "linux" || display);
  }).pipe(Effect.orElseSucceed(() => false));

// external: a Secret Service call on a locked collection waits for an unlock prompt, and its native
// thread blocks process.exit until answered, so a timeout cannot recover where no prompt can show.
const osStoreLocked = Effect.gen(function* () {
  if (process.platform !== "linux" || (yield* displayReachable(process.platform))) return false;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const answer = yield* spawner.string(
    ChildProcess.make(
      "busctl",
      [
        "--user",
        "--timeout=2",
        "get-property",
        "org.freedesktop.secrets",
        "/org/freedesktop/secrets/aliases/default",
        "org.freedesktop.Secret.Collection",
        "Locked",
      ],
      { stdin: "ignore", stderr: "ignore" },
    ),
  );
  return answer.trim() === "b true";
}).pipe(
  Effect.timeout("3 seconds"),
  Effect.orElseSucceed(() => false),
);
// external: without a pinned store, @napi-rs/keyring falls back on Linux to the kernel keyring,
// which is lost on restart and refuses writes once the user's key quota is spent.
const openEntry = (service: string, account: string) =>
  Effect.tryPromise({
    try: async () => {
      const { AsyncEntry } = await import("@napi-rs/keyring");
      return new AsyncEntry(service, account, { linux: { store: "secret-service" } });
    },
    catch: authError,
  }).pipe(Effect.option);
const osEntry = (service: string, account: string) =>
  Effect.flatMap(osStoreLocked, (locked) =>
    locked ? Effect.succeed(Option.none<AsyncEntry>()) : openEntry(service, account),
  );
const credentialFile = (service: string, account: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* authDirectory;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    return path.join(directory, `${yield* digest(`${service}\n${account}`)}.json`);
  });
const storedPassword = (entry: Option.Option<AsyncEntry>) =>
  Option.isNone(entry)
    ? Effect.succeed(undefined)
    : Effect.tryPromise({
        try: (signal) => entry.value.getPassword(signal),
        catch: authError,
      }).pipe(
        Effect.map((stored) => (typeof stored === "string" ? stored : undefined)),
        Effect.orElseSucceed(() => undefined),
      );
const readFileCredential = (service: string, account: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* credentialFile(service, account);
    return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined;
  });
const readOsCredential = (service: string, account: string) =>
  Effect.flatMap(osEntry(service, account), storedPassword);
const readCredential = (service: string, account: string) =>
  Effect.gen(function* () {
    const file = yield* readFileCredential(service, account);
    return file ?? (yield* readOsCredential(service, account));
  }).pipe(Effect.catchTag("PlatformError", authError));
const writeCredential = (service: string, account: string, value: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* credentialFile(service, account);
    const os = yield* osEntry(service, account);
    const inOsStore = Option.isSome(os)
      ? yield* Effect.tryPromise({
          try: (signal) => os.value.setPassword(value, signal),
          catch: authError,
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
      : false;
    if (inOsStore) {
      yield* fs.remove(file, { force: true });
      return Option.none<string>();
    }
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    yield* fs.writeFileString(temporary, value, { mode: 0o600 });
    yield* fs.rename(temporary, file);
    return Option.some(file);
  }).pipe(Effect.catchTag("PlatformError", authError));
const deleteCredential = (service: string, account: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const os = yield* osEntry(service, account);
    if (Option.isSome(os))
      yield* Effect.tryPromise({
        try: (signal) => os.value.deletePassword(signal),
        catch: authError,
      }).pipe(Effect.ignore);
    yield* fs.remove(yield* credentialFile(service, account), { force: true });
    if ((yield* readCredential(service, account)) !== undefined) return yield* authError();
  }).pipe(Effect.catchTag("PlatformError", authError));
const osStoreHolds = (service: string, account: string) =>
  Effect.gen(function* () {
    if (yield* osStoreLocked) return yield* authError();
    const os = yield* openEntry(service, account);
    if (Option.isNone(os)) return false;
    const stored = yield* Effect.tryPromise({
      try: (signal) => os.value.getPassword(signal),
      catch: authError,
    });
    return typeof stored === "string";
  });
const sent = (request: HttpClientRequest.HttpClientRequest) => ({
  method: request.method,
  path: parseUrl(request.url)?.pathname ?? request.url,
});
export type HostHeaders = (url: string | URL) => Readonly<Record<string, string>>;
const SavedHeaderEnv = Schema.fromJsonString(
  Schema.Struct({ host: RegistryOrigin, headers: HeaderEnv }),
);
const headerEnvFile = (host: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(yield* authDirectory, `${yield* digest(`header-env\n${host}`)}.headers.json`);
  });
const savedHeaderEnv = (host: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* headerEnvFile(host);
    if (!(yield* fs.exists(file))) return {} satisfies HeaderEnv;
    const saved = yield* Schema.decodeUnknownEffect(SavedHeaderEnv)(
      yield* fs.readFileString(file),
    ).pipe(Effect.mapError(() => new SignInStateInvalid({ file })));
    if (saved.host !== host) return yield* new SignInStateInvalid({ file });
    return saved.headers;
  });
const saveHeaderEnv = (host: string, headers: HeaderEnv) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(yield* authDirectory, { recursive: true, mode: 0o700 });
    const file = yield* headerEnvFile(host);
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    yield* fs.writeFileString(temporary, JSON.stringify({ host, headers }), { mode: 0o600 });
    yield* fs.rename(temporary, file);
  });
const passedHeaderEnv = Effect.serviceOption(headerEnvSetting).pipe(Effect.map(Option.flatten));
const resolveHeaders = (host: string, headerEnv: HeaderEnv) =>
  Effect.gen(function* () {
    const headers: Record<string, string> = Object.create(null);
    for (const [header, variable] of Object.entries(headerEnv)) {
      const value = yield* Config.Redacted(variable).pipe(Config.option);
      if (Option.isNone(value) || Redacted.value(value.value) === "")
        return yield* new HeaderVariableUnset({ host, header, variable });
      headers[header] = Redacted.value(value.value);
    }
    const values = Redacted.make(headers);
    const forRequest: HostHeaders = (url) =>
      parseUrl(String(url))?.origin === host ? Redacted.value(values) : {};
    return forRequest;
  });
export const hostHeaders = (host: string) =>
  Effect.gen(function* () {
    const passed = yield* passedHeaderEnv;
    return yield* resolveHeaders(
      host,
      Option.isSome(passed) ? passed.value : yield* savedHeaderEnv(host),
    );
  });
const fetchJson = <A>(
  request: HttpClientRequest.HttpClientRequest,
  schema: Schema.Decoder<A>,
  headers: HostHeaders,
) =>
  HttpClient.execute(HttpClientRequest.setHeaders(request, headers(request.url))).pipe(
    Effect.mapError(() => new HostRequestFailed({ reason: "network", ...sent(request) })),
    Effect.flatMap((response) =>
      response.status >= 200 && response.status < 300
        ? response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(schema)),
            Effect.mapError(
              () =>
                new HostRequestFailed({
                  reason: "response",
                  ...sent(request),
                  status: response.status,
                }),
            ),
          )
        : Effect.fail(
            new HostRequestFailed({ reason: "status", ...sent(request), status: response.status }),
          ),
    ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provide(FetchHttpClient.layer),
  );
const request = <A>(
  url: string,
  body: URLSearchParams | object,
  schema: Schema.Decoder<A>,
  headers: HostHeaders,
) =>
  body instanceof URLSearchParams
    ? fetchJson(
        HttpClientRequest.post(url).pipe(HttpClientRequest.bodyUrlParams(body)),
        schema,
        headers,
      )
    : HttpClientRequest.bodyJson(HttpClientRequest.post(url), body).pipe(
        Effect.mapError(authError),
        Effect.flatMap((request) => fetchJson(request, schema, headers)),
      );
const Endpoint = Schema.String.check(
  Schema.makeFilter((input) => Schema.is(RegistryOrigin)(parseUrl(input)?.origin ?? "")),
);
const isMcpResource = (resource: string) => {
  const url = parseUrl(resource);
  return (
    url !== null &&
    Schema.is(RegistryOrigin)(url.origin) &&
    url.pathname === "/mcp" &&
    url.search === "" &&
    url.hash === ""
  );
};
/**
 * Find the host's MCP resource and its authorization server, as RFC 9728 and RFC 8414 clients
 * do: the resource names its issuer, and the issuer's own origin serves the endpoints, which may
 * be on another host than the API (hosted Executor's are). The issuer must match exactly. The
 * resource is the `/mcp` endpoint the host names.
 */
const discover = (host: string, headers: HostHeaders) =>
  Effect.gen(function* () {
    const protectedResource = yield* fetchJson(
      HttpClientRequest.get(`${host}/.well-known/oauth-protected-resource/mcp`),
      Schema.Struct({
        resource: Schema.String,
        authorization_servers: Schema.NonEmptyArray(Endpoint),
      }),
      headers,
    );
    if (!isMcpResource(protectedResource.resource))
      return yield* new HostRequestFailed({
        reason: "response",
        method: "GET",
        path: "/.well-known/oauth-protected-resource/mcp",
      });
    const issuer = protectedResource.authorization_servers[0];
    const issuerUrl = new URL(issuer);
    const metadata = yield* fetchJson(
      HttpClientRequest.get(
        `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerUrl.pathname.replace(/\/$/, "")}`,
      ),
      Schema.Struct({
        issuer: Schema.String,
        token_endpoint: Endpoint,
        registration_endpoint: Endpoint,
        // RFC 8628; hosts released before device sign-in do not advertise it.
        device_authorization_endpoint: Schema.optional(Endpoint),
      }),
      headers,
    );
    if (metadata.issuer !== issuer)
      return yield* new HostRequestFailed({
        reason: "response",
        method: "GET",
        path: "/.well-known/oauth-authorization-server",
      });
    return {
      resource: protectedResource.resource,
      token: metadata.token_endpoint,
      registration: metadata.registration_endpoint,
      device: metadata.device_authorization_endpoint,
    };
  });
export const mcpResource = (host: string, headers: HostHeaders) =>
  Schema.decodeUnknownEffect(RegistryOrigin)(host).pipe(
    Effect.mapError(authError),
    Effect.andThen(discover(host, headers)),
    Effect.map(({ resource }) => resource),
  );
const withSessionLock = <A, E, R>(host: string, work: Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* authDirectory;
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      const key = yield* digest(host);
      yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            lock(directory, {
              lockfilePath: path.join(directory, `${key}.lock`),
              stale: 30000,
              retries: { retries: 12, minTimeout: 100, maxTimeout: 1000 },
            }),
          catch: authError,
        }),
        (release) => Effect.promise(() => release()),
      );
      return yield* work;
    }),
  ).pipe(Effect.catchTag("PlatformError", authError));

export const sessionRefreshMarginMs = 60_000;

const sessionCacheMs = 10_000;
const sessions = new Map<string, { readonly session: ToolsSession; readonly cachedAt: number }>();

const liveSession = (key: string) => {
  const cached = sessions.get(key);
  const now = Date.now();
  return cached !== undefined &&
    now - cached.cachedAt < sessionCacheMs &&
    cached.session.expiresAt > now + sessionRefreshMarginMs
    ? cached.session
    : undefined;
};

const rememberSession = (key: string, session: ToolsSession) => {
  sessions.set(key, { session, cachedAt: Date.now() });
  return session;
};

export const forgetSession = (key: string) =>
  Effect.sync(() => {
    sessions.delete(key);
  });

const refusedRefresh = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

const refreshDue = (host: string, saved: ToolsSession) =>
  Effect.gen(function* () {
    if (saved.expiresAt > Date.now() + sessionRefreshMarginMs) return Option.none<ToolsSession>();
    const headers = yield* hostHeaders(host);
    const endpoints = yield* discover(host, headers);
    const refresh = HttpClientRequest.post(endpoints.token).pipe(
      HttpClientRequest.setHeaders(headers(endpoints.token)),
      HttpClientRequest.bodyUrlParams(
        new URLSearchParams({
          grant_type: "refresh_token",
          client_id: saved.clientId,
          refresh_token: saved.refreshToken,
        }),
      ),
    );
    const response = yield* HttpClient.execute(refresh).pipe(
      Effect.mapError(() => new HostRequestFailed({ reason: "network", ...sent(refresh) })),
    );
    const { status } = response;
    if (status === 400 || status === 401) {
      const refused = yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(TokenError)),
        Effect.option,
      );
      if (Option.isSome(refused) && refusedRefresh.has(refused.value.error))
        return yield* authError();
    }
    if (status !== 200)
      return yield* new HostRequestFailed({ reason: "status", ...sent(refresh), status });
    const fresh = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Token)),
      Effect.mapError(
        () => new HostRequestFailed({ reason: "response", ...sent(refresh), status }),
      ),
    );
    return Option.some({
      ...saved,
      accessToken: fresh.access_token,
      refreshToken: fresh.refresh_token,
      expiresAt: Date.now() + fresh.expires_in * 1000,
    });
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provide(FetchHttpClient.layer),
  );

const decodeSession = (raw: string | undefined) =>
  raw === undefined
    ? Option.none<ToolsSession>()
    : Schema.decodeUnknownOption(Schema.fromJsonString(ToolsSession))(raw);

const lastSaved = (saved: ReadonlyArray<Option.Option<ToolsSession>>) =>
  Option.fromNullishOr(
    saved
      .flatMap((session) => (Option.isSome(session) ? [session.value] : []))
      .reduce<ToolsSession | undefined>(
        (latest, session) =>
          latest === undefined || (session.savedAt ?? 0) > (latest.savedAt ?? 0) ? session : latest,
        undefined,
      ),
  );

const readToolsSession = (key: string) =>
  Effect.gen(function* () {
    return lastSaved([
      decodeSession(yield* readFileCredential(toolsService, key)),
      decodeSession(yield* readOsCredential(toolsService, key)),
    ]);
  }).pipe(Effect.catchTag("PlatformError", authError));

const writeToolsSession = (key: string, session: ToolsSession) =>
  writeCredential(toolsService, key, JSON.stringify({ ...session, savedAt: Date.now() }));

export const toolsSession = (host: string, key: string) =>
  Effect.gen(function* () {
    yield* Schema.decodeUnknownEffect(RegistryOrigin)(host).pipe(Effect.mapError(authError));
    const cached = liveSession(key);
    if (cached !== undefined) return Redacted.make(cached);
    return yield* withSessionLock(
      host,
      Effect.gen(function* () {
        const saved = yield* readToolsSession(key);
        if (Option.isNone(saved)) return yield* authError();
        const fresh = yield* refreshDue(host, saved.value);
        const current = Option.getOrElse(fresh, () => saved.value);
        if (Option.isSome(fresh)) yield* writeToolsSession(key, current);
        return Redacted.make(rememberSession(key, current));
      }),
    );
  }).pipe(Effect.tapError(() => Effect.sync(() => sessions.delete(key))));

const contextRequest = { method: "GET", path: "/api/context" };
const ContextAnswer = Schema.Struct({
  organization: Schema.String,
  gitOrigins: Schema.optional(Schema.Array(RegistryOrigin)),
});
const readAppManagement = (host: string, accessToken: string, headers: HostHeaders) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(
      HttpClientRequest.get(`${host}${contextRequest.path}`).pipe(
        HttpClientRequest.setHeaders(headers(host)),
        HttpClientRequest.bearerToken(accessToken),
      ),
    ).pipe(Effect.mapError(() => new HostRequestFailed({ reason: "network", ...contextRequest })));
    const { status } = response;
    if (status === 401) return yield* authError();
    if (status === 403) return yield* new AppClientError({ reason: "forbidden" });
    if (status !== 200)
      return yield* new HostRequestFailed({ reason: "status", ...contextRequest, status });
    const context = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ContextAnswer)),
      Effect.mapError(
        () => new HostRequestFailed({ reason: "response", ...contextRequest, status }),
      ),
    );
    return {
      organization: context.organization,
      gitOrigins: (context.gitOrigins ?? []).filter((origin) => origin !== host),
    } satisfies typeof AppManagement.Type;
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.fail(new HostRequestFailed({ reason: "network", ...contextRequest })),
    }),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provide(FetchHttpClient.layer),
  );

const saveWithAppManagement = (host: string, key: string, session: ToolsSession) =>
  Effect.gen(function* () {
    const file = yield* writeToolsSession(key, session);
    for (const origin of session.appManagement?.gitOrigins ?? [])
      yield* writeCredential(gitService, origin, host);
    return file;
  });

export const appManagementSession = (host: string, key: string) =>
  Effect.gen(function* () {
    yield* Schema.decodeUnknownEffect(RegistryOrigin)(host).pipe(Effect.mapError(authError));
    const cached = liveSession(key);
    if (cached?.appManagement !== undefined)
      return Redacted.make({
        accessToken: cached.accessToken,
        expiresAt: cached.expiresAt,
        ...cached.appManagement,
      });
    return yield* withSessionLock(
      host,
      Effect.gen(function* () {
        const saved = cached ?? Option.getOrUndefined(yield* readToolsSession(key));
        if (saved === undefined) return yield* authError();
        const refreshed = yield* refreshDue(host, saved);
        const current = Option.getOrElse(refreshed, () => saved);
        if (Option.isSome(refreshed)) yield* writeToolsSession(key, current);
        const appManagement =
          current.appManagement ??
          (yield* readAppManagement(host, current.accessToken, yield* hostHeaders(host)));
        const session = rememberSession(key, { ...current, appManagement });
        if (current.appManagement === undefined) yield* saveWithAppManagement(host, key, session);
        return Redacted.make({
          accessToken: session.accessToken,
          expiresAt: session.expiresAt,
          ...appManagement,
        });
      }),
    );
  }).pipe(Effect.tapError(() => Effect.sync(() => sessions.delete(key))));

export const gitSession = (
  origin: string,
  requestedHost: Option.Option<string>,
  profile: Option.Option<string>,
) =>
  Effect.gen(function* () {
    const host = yield* Option.match(requestedHost, {
      onSome: Effect.succeed,
      onNone: () =>
        Effect.gen(function* () {
          const named = yield* readCredential(gitService, origin);
          if (named !== undefined) return named;
          if (
            Option.isSome(yield* readProfileIndex(origin)) ||
            (yield* readCredential(toolsService, origin)) !== undefined
          )
            return origin;
          return Option.getOrElse(yield* rememberedHost, () => origin);
        }),
    });
    const selected = yield* selectProfile(host, profile);
    const session = yield* appManagementSession(host, selected.key);
    return host === origin || Redacted.value(session).gitOrigins.includes(origin)
      ? Option.some(session)
      : Option.none();
  });

const scope = "mcp offline_access";
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
type Endpoints = Effect.Success<ReturnType<typeof discover>>;
const fail = (reason: LoginFailed["reason"]) => () => new LoginFailed({ reason });
const retryAfter = (headers: Readonly<Record<string, string | undefined>>) => {
  const seconds = Number(headers["retry-after"] ?? headers["x-retry-after"]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
};

const openBrowser = (platform: string, url: string) =>
  Effect.gen(function* () {
    if (!(yield* displayReachable(platform))) return;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [opener, ...args] =
      platform === "darwin"
        ? ["open", url]
        : platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler", url]
          : ["xdg-open", url];
    const command = ChildProcess.make(opener, args, {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    yield* Effect.scoped(spawner.spawn(command).pipe(Effect.flatMap((child) => child.unref))).pipe(
      Effect.ignore,
    );
  });

/**
 * RFC 8628 device authorization: register a public client, print where to approve and the code,
 * open that page when a browser can, then poll the token endpoint at the host's interval, slowing
 * down when asked, until approval, denial or expiry.
 */
const deviceLogin = (endpoints: Endpoints, platform: string, headers: HostHeaders) =>
  Effect.gen(function* () {
    if (endpoints.device === undefined) return yield* fail("unsupported")();
    const client = yield* request(
      endpoints.registration,
      {
        client_name: "Executor CLI",
        token_endpoint_auth_method: "none",
        grant_types: [deviceGrant, "refresh_token"],
        response_types: [],
        scope,
      },
      Schema.Struct({ client_id: Schema.NonEmptyString }),
      headers,
    ).pipe(Effect.mapError(fail("registration")));
    const started = yield* request(
      endpoints.device,
      new URLSearchParams({ client_id: client.client_id, scope, resource: endpoints.resource }),
      Schema.Struct({
        device_code: Schema.NonEmptyString,
        user_code: Schema.NonEmptyString,
        verification_uri: Endpoint,
        verification_uri_complete: Schema.optional(Endpoint),
        expires_in: Schema.Number,
        interval: Schema.optional(Schema.Number),
      }),
      headers,
    ).pipe(Effect.mapError(fail("registration")));
    yield* Console.error(
      [
        "",
        ...(started.verification_uri_complete === undefined
          ? [
              `To sign in, open ${started.verification_uri}`,
              `and enter the code ${started.user_code}`,
            ]
          : [
              `To sign in, open ${started.verification_uri_complete}`,
              `and check that it shows the code ${started.user_code}`,
            ]),
        "",
        "Waiting for approval...",
      ].join("\n"),
    );
    yield* openBrowser(platform, started.verification_uri_complete ?? started.verification_uri);
    const poll = HttpClientRequest.post(endpoints.token).pipe(
      HttpClientRequest.setHeaders(headers(endpoints.token)),
      HttpClientRequest.bodyUrlParams(
        new URLSearchParams({
          grant_type: deviceGrant,
          device_code: started.device_code,
          client_id: client.client_id,
        }),
      ),
    );
    const deadline = (yield* Clock.currentTimeMillis) + started.expires_in * 1000;
    const wait = (
      interval: number,
      delay = interval,
    ): Effect.Effect<typeof Token.Type, LoginFailed> =>
      Effect.gen(function* () {
        yield* Effect.sleep(Duration.seconds(delay));
        if ((yield* Clock.currentTimeMillis) >= deadline) return yield* fail("expired")();
        const response = yield* HttpClient.execute(poll).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provide(FetchHttpClient.layer),
          Effect.mapError(fail("token")),
        );
        if (response.status === 200)
          return yield* response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Token)),
            Effect.mapError(fail("token")),
          );
        if (response.status === 429)
          return yield* wait(interval + 5, Math.max(interval + 5, retryAfter(response.headers)));
        const { error } = yield* response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(TokenError)),
          Effect.mapError(fail("token")),
        );
        if (error === "authorization_pending") return yield* wait(interval);
        if (error === "slow_down") return yield* wait(interval + 5);
        return yield* fail(
          error === "access_denied" ? "denied" : error === "expired_token" ? "expired" : "token",
        )();
      });
    return { clientId: client.client_id, token: yield* wait(started.interval ?? 5) };
  });

const RememberedHost = Schema.fromJsonString(Schema.Struct({ host: RegistryOrigin }));
const rememberedFile = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* authDirectory, "host.json");
});
export const rememberedHost = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = yield* rememberedFile;
  if (!(yield* fs.exists(file))) return Option.none<string>();
  const text = yield* fs.readFileString(file);
  const { host } = yield* Schema.decodeUnknownEffect(RememberedHost)(text).pipe(
    Effect.mapError(() => new SignInStateInvalid({ file })),
  );
  return Option.some(host);
});
const saveState = (file: string, value: object) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    yield* fs.writeFileString(temporary, JSON.stringify(value), { mode: 0o600 });
    yield* fs.rename(temporary, file);
  });
const remember = (host: string) =>
  Effect.flatMap(rememberedFile, (file) => saveState(file, { host }));

export const ProfileName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u, {
    expected:
      "a profile name of up to 64 letters, digits, dots, underscores or dashes, starting with a letter or digit",
  }),
);
const ProfileIndex = Schema.Struct({
  names: Schema.Array(ProfileName),
  active: Schema.NullOr(ProfileName),
}).check(
  Schema.makeFilter(
    ({ names, active }) =>
      new Set(names).size === names.length && (active === null || names.includes(active)),
  ),
);
type ProfileIndex = typeof ProfileIndex.Type;

const profileKey = (host: string, name: string) => (name === "default" ? host : `${host}#${name}`);
const profileFile = (host: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(yield* authDirectory, `profiles-${yield* digest(host)}.json`);
  });
const readProfileIndex = (host: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* profileFile(host);
    if (!(yield* fs.exists(file))) return Option.none<ProfileIndex>();
    const text = yield* fs.readFileString(file);
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProfileIndex))(text).pipe(
      Effect.map(Option.some),
      Effect.mapError(() => new SignInStateInvalid({ file })),
    );
  });
const profilesFor = (host: string) =>
  Effect.gen(function* () {
    const index = yield* readProfileIndex(host);
    if (Option.isSome(index)) return index.value;
    const legacy = Option.isSome(yield* readToolsSession(host));
    return { names: legacy ? ["default"] : [], active: legacy ? "default" : null };
  });
const missingProfile = (host: string, name: string) =>
  new ToolInputInvalid({
    message: `No saved profile "${name}" on ${host}. Run executor login --host ${host} --profile ${name}.`,
  });
export const selectProfile = (host: string, requested: Option.Option<string>) =>
  Effect.gen(function* () {
    const index = yield* readProfileIndex(host);
    const name = Option.getOrElse(requested, () =>
      Option.isSome(index) ? index.value.active : "default",
    );
    if (name === null)
      return yield* new ToolInputInvalid({
        message: `No active profile on ${host}. Run executor profiles, then executor switch <name>.`,
      });
    if (Option.isSome(index) ? !index.value.names.includes(name) : name !== "default")
      return yield* missingProfile(host, name);
    return {
      name,
      key: profileKey(host, name),
      showProfile:
        Option.isSome(requested) ||
        name !== "default" ||
        (Option.isSome(index) && index.value.names.length > 1),
    };
  });
export const listProfiles = (host: string) =>
  withSessionLock(
    host,
    Effect.gen(function* () {
      const { names, active } = yield* profilesFor(host);
      return yield* Effect.forEach(names, (name) =>
        Effect.gen(function* () {
          const session = yield* readToolsSession(profileKey(host, name));
          if (Option.isNone(session)) return yield* missingProfile(host, name);
          return {
            host,
            name,
            active: name === active,
            organization: session.value.appManagement?.organization ?? null,
          };
        }),
      );
    }),
  );

const activate = (host: string, name: string, index: ProfileIndex) =>
  Effect.gen(function* () {
    const names = index.names.includes(name) ? index.names : [...index.names, name];
    yield* saveState(yield* profileFile(host), { names, active: name });
    yield* remember(host);
  });
export const switchProfile = (host: string, name: string) =>
  withSessionLock(
    host,
    Effect.gen(function* () {
      const index = yield* profilesFor(host);
      if (
        !index.names.includes(name) ||
        Option.isNone(yield* readToolsSession(profileKey(host, name)))
      )
        return yield* missingProfile(host, name);
      yield* activate(host, name, index);
    }),
  );

const reportFileFallback = (saved: Option.Option<string>) =>
  Option.isSome(saved)
    ? Effect.flatMap(osStoreLocked, (locked) =>
        Console.error(
          `${locked ? "The system credential store is locked" : "No system credential store is available"}, so the session is saved in ${saved.value}, readable only by you.`,
        ),
      )
    : Effect.void;

export const toolsLogin = (host: string, platform: string, name: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* Schema.decodeUnknownEffect(RegistryOrigin)(host).pipe(Effect.mapError(fail("host")));
      const passed = yield* passedHeaderEnv;
      const headers = yield* hostHeaders(host);
      const endpoints = yield* discover(host, headers).pipe(Effect.mapError(fail("host")));
      const { clientId, token } = yield* deviceLogin(endpoints, platform, headers);
      const appManagement = yield* readAppManagement(host, token.access_token, headers).pipe(
        Effect.option,
      );
      const session: ToolsSession = {
        clientId,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: Date.now() + token.expires_in * 1000,
        resource: endpoints.resource,
        ...(Option.isSome(appManagement) ? { appManagement: appManagement.value } : {}),
      };
      const key = profileKey(host, name);
      const saved = yield* withSessionLock(
        host,
        Effect.gen(function* () {
          const index = yield* profilesFor(host);
          const file = yield* saveWithAppManagement(host, key, session);
          if (name === "default") yield* deleteCredential(retiredAppSignInService, host);
          if (Option.isSome(passed)) yield* saveHeaderEnv(host, passed.value);
          yield* activate(host, name, index);
          return file;
        }),
      ).pipe(Effect.mapError(fail("storage")));
      rememberSession(key, session);
      yield* reportFileFallback(saved);
      return session;
    }),
  );

export const logout = (host: string, profile: Option.Option<string>) =>
  withSessionLock(
    host,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { name, key } = yield* selectProfile(host, profile);
      const index = yield* profilesFor(host);
      const names = index.names.filter((other) => other !== name);
      const retired =
        name === "default" ? yield* readCredential(retiredAppSignInService, host) : undefined;
      const signIn = yield* readToolsSession(key);
      if (names.length === 0 && Option.isSome(signIn))
        for (const origin of signIn.value.appManagement?.gitOrigins ?? [])
          if ((yield* readCredential(gitService, origin)) === host)
            yield* deleteCredential(gitService, origin);
      if (name === "default") yield* deleteCredential(retiredAppSignInService, host);
      yield* deleteCredential(toolsService, key);
      sessions.delete(key);
      const held = yield* osStoreHolds(toolsService, key).pipe(
        Effect.mapError(() => new SignOutUnconfirmed({ host, profile: name })),
      );
      if (held) return yield* new SignOutUnconfirmed({ host, profile: name });
      if (names.length > 0) {
        yield* saveState(yield* profileFile(host), {
          names,
          active: index.active === name ? null : index.active,
        });
      } else {
        yield* fs.remove(yield* profileFile(host), { force: true });
        yield* fs.remove(yield* headerEnvFile(host), { force: true });
        const remembered = yield* rememberedHost.pipe(
          Effect.catchTag("SignInStateInvalid", () => Effect.succeed(Option.some(host))),
        );
        if (Option.isSome(remembered) && remembered.value === host)
          yield* fs.remove(yield* rememberedFile, { force: true });
      }
      return { name, removed: retired !== undefined || Option.isSome(signIn) };
    }),
  );
