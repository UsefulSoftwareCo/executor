import { Config, Effect, FileSystem, Option, Path, Redacted, Schema } from "effect";
import { type Command, Flag } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { hostedExecutorOrigin } from "@executor-js/sdk/hosted-origin";
import {
  HostRequestFailed,
  LoginFailed,
  ToolInputInvalid,
  ToolsSignInRequired,
} from "../client-error.ts";
import {
  ProfileName,
  RegistryOrigin,
  forgetSession,
  hostHeaders,
  mcpResource,
  rememberedHost,
  selectProfile,
  toolsSession,
  type HostHeaders,
} from "./node-auth.ts";

export interface LocalServer {
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
}

export const hostFlag = Flag.String("host").pipe(
  Flag.withDescription(
    `Executor origin, such as ${hostedExecutorOrigin}. Defaults to EXECUTOR_HOST, then the host you signed in to last, then the local background Executor, which starts if needed`,
  ),
  Flag.withFallbackConfig(Config.String("EXECUTOR_HOST")),
  Flag.optional,
);

export const profileFlag = Flag.String("profile").pipe(
  Flag.withDescription(
    "Saved sign-in on this host. Defaults to EXECUTOR_PROFILE, then the active profile",
  ),
  Flag.withFallbackConfig(Config.String("EXECUTOR_PROFILE")),
  Flag.withSchema(ProfileName),
  Flag.optional,
);
export const targetFlags = { origin: hostFlag, profile: profileFlag };
export type TargetFlags = Command.Command.Config.Infer<typeof targetFlags>;

export const namedHost = (flag: Option.Option<string>) =>
  Option.isSome(flag) ? Effect.succeed(flag) : rememberedHost;

export const requiredHost = (flag: Option.Option<string>) =>
  Effect.gen(function* () {
    const host = yield* namedHost(flag);
    if (Option.isNone(host)) return yield* new ToolsSignInRequired({});
    if (!Schema.is(RegistryOrigin)(host.value)) return yield* new LoginFailed({ reason: "host" });
    return host.value;
  });

export const targetHost = ({ origin, profile }: TargetFlags) =>
  Option.isSome(profile) ? requiredHost(origin).pipe(Effect.map(Option.some)) : namedHost(origin);

export const credentials = (host: string, profile: Option.Option<string>) =>
  Effect.gen(function* () {
    const token = yield* Config.Redacted("EXECUTOR_ACCESS_TOKEN").pipe(Config.option);
    const key = yield* Config.Redacted("EXECUTOR_API_KEY").pipe(Config.option);
    if (Option.isSome(profile) && (Option.isSome(token) || Option.isSome(key)))
      return yield* new ToolInputInvalid({
        message: "Unset EXECUTOR_ACCESS_TOKEN and EXECUTOR_API_KEY to use a saved profile.",
      });
    if (Option.isSome(token)) return { kind: "token" as const, token: token.value };
    if (Option.isSome(key) && loopback(host)) return { kind: "local" as const, token: key.value };
    return { kind: "saved" as const, ...(yield* selectProfile(host, profile)) };
  });

const loopback = (origin: string) =>
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname);

export interface ToolsTarget<E = never> {
  readonly host: string;
  readonly profile?: string;
  readonly sessionKey?: string;
  readonly url: string;
  readonly token: Effect.Effect<Redacted.Redacted<string>, E>;
  readonly headers: HostHeaders;
  readonly local: boolean;
  readonly refresh?: Effect.Effect<void>;
}

const localServers = new Map<string, LocalServer>();
const localServerKey = "local";

const cachedLocalServer = <E, R>(localServer: Effect.Effect<LocalServer, E, R>) => {
  const cached = localServers.get(localServerKey);
  return cached === undefined
    ? localServer.pipe(
        Effect.tap((server) =>
          Effect.sync(() => {
            localServers.set(localServerKey, server);
          }),
        ),
      )
    : Effect.succeed(cached);
};

export const toolsTarget = <E, R>(
  flag: TargetFlags,
  localServer: Effect.Effect<LocalServer, E, R> | undefined,
  options: { readonly fresh: boolean },
) =>
  Effect.gen(function* () {
    const target = (resolved: ToolsTarget<E | ToolsSignInRequired | HostRequestFailed>) => resolved;
    const host = yield* targetHost(flag);
    if (Option.isNone(host)) {
      if (localServer === undefined) return yield* new ToolsSignInRequired({});
      const local = yield* cachedLocalServer(localServer);
      const services = yield* Effect.context<R>();
      return target({
        host: local.url,
        url: `${local.url}/mcp`,
        headers: yield* hostHeaders(local.url),
        token: options.fresh
          ? cachedLocalServer(localServer).pipe(
              Effect.map(({ token }) => token),
              Effect.provideContext(services),
            )
          : Effect.succeed(local.token),
        local: true,
        ...(options.fresh
          ? {
              refresh: Effect.sync(() => {
                localServers.delete(localServerKey);
              }),
            }
          : {}),
      });
    }
    const origin = host.value;
    if (!Schema.is(RegistryOrigin)(origin)) return yield* new LoginFailed({ reason: "host" });
    const source = yield* credentials(origin, flag.profile);
    const headers = yield* hostHeaders(origin);
    if (source.kind === "token")
      return target({
        host: origin,
        url: yield* mcpResource(origin, headers).pipe(
          Effect.mapError(() => new LoginFailed({ reason: "host" })),
        ),
        token: Effect.succeed(source.token),
        headers,
        local: false,
      });
    if (source.kind === "local")
      return target({
        host: origin,
        url: `${origin}/mcp`,
        token: Effect.succeed(source.token),
        headers,
        local: false,
      });
    const signedIn = (error: Effect.Error<ReturnType<typeof toolsSession>>) =>
      Schema.is(HostRequestFailed)(error)
        ? error
        : new ToolsSignInRequired({ host: origin, profile: source.name });
    const session = yield* toolsSession(origin, source.key).pipe(Effect.mapError(signedIn));
    const services = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
    >();
    return target({
      host: origin,
      ...(source.showProfile ? { profile: source.name } : {}),
      sessionKey: source.key,
      url: Redacted.value(session).resource,
      token: toolsSession(origin, source.key).pipe(
        Effect.map((fresh) => Redacted.make(Redacted.value(fresh).accessToken)),
        Effect.mapError(signedIn),
        Effect.provideContext(services),
      ),
      headers,
      local: false,
      refresh: forgetSession(source.key),
    });
  });
