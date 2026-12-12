import { AlchemyContext } from "alchemy/AlchemyContext";
import { Stage } from "alchemy/Stage";
import { singleResourceOrigin, type ResourceOrigins } from "@executor-js/hosted-server";
import { isLoopbackHostname } from "@executor-js/utils/url-policy";
import { Config, Effect, Option, Schema } from "effect";
import { TestStageSlug } from "../contracts/test-stage-lifetime.ts";
import {
  configuredForkProductDomain,
  configuredTestStageDomain,
  isUpstreamExecutorDomain,
} from "./fork-config.ts";

export const testStagePrefix = "test-";

export const productionStage = "v2";

export const productionApiWorkerName = "executor-next-hosted-api-v2-qs32brgjwvt7ytx4";

export interface TestStage {
  readonly name: string;
  readonly slug: string;
  readonly domain: string;
  readonly origin: string;
}

export const stageName = Effect.serviceOption(Stage).pipe(
  Effect.flatMap(
    Option.match({
      onSome: (stage) => Effect.succeed(Option.some(stage)),
      onNone: () => Config.String("ALCHEMY_STAGE").pipe(Config.option),
    }),
  ),
);

export const testStage = Effect.gen(function* () {
  const name = yield* stageName;
  if (Option.isNone(name) || !name.value.startsWith(testStagePrefix))
    return Option.none<TestStage>();
  const slug = yield* Schema.decodeUnknownEffect(TestStageSlug)(
    name.value.slice(testStagePrefix.length),
  );
  const domain = yield* configuredTestStageDomain;
  return Option.some<TestStage>({
    name: name.value,
    slug,
    domain,
    origin: `https://${slug}.${domain}`,
  });
});

const Origin = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === "https:" ||
            (url.protocol === "http:" && isLoopbackHostname(url.hostname))) &&
          url.origin === value
        );
      } catch {
        return false;
      }
    },
    {
      message:
        "BETTER_AUTH_URL must be an HTTPS origin without a trailing slash. Only Cloud " +
        "development on a loopback host may use plain HTTP.",
    },
  ),
);

export const productZone = "executor.sh";

export const customDomain = (origin: URL) =>
  Effect.gen(function* () {
    const hostname = origin.hostname;
    const stage = Option.getOrUndefined(yield* stageName);
    if (isUpstreamExecutorDomain(hostname))
      return yield* Effect.die(
        new Error(
          `Stage ${stage ?? "<unset>"} cannot use ${hostname}: upstream Executor domains are not owned by this fork.`,
        ),
      );
    return hostname;
  });

export const cloudOrigin = testStage.pipe(
  Effect.flatMap(
    Option.match({
      onSome: (stage) => Effect.succeed(stage.origin),
      onNone: () =>
        Effect.gen(function* () {
          const origin = yield* Config.String("BETTER_AUTH_URL").pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Origin)),
          );
          if (Option.getOrUndefined(yield* stageName) === productionStage) {
            const domain = yield* configuredForkProductDomain;
            const hostname = new URL(origin).hostname;
            if (hostname === domain || !hostname.endsWith(`.${domain}`))
              return yield* Effect.die(
                new Error(
                  "BETTER_AUTH_URL must use an operator-owned subdomain of EXECUTOR_FORK_PRODUCT_DOMAIN.",
                ),
              );
          }
          return origin;
        }),
    }),
  ),
);

export const hostRoles = ["app", "mcp", "api"] as const;
export type HostRole = (typeof hostRoles)[number];

export interface RoleHosts {
  readonly origins: { readonly [Role in HostRole]: string };
  /**
   * The origin v1's edge forwards from: `https://executor.sh` in production. A test stage's
   * forwarding Worker serves `edge.<slug>.<test domain>`; a local run's Worker serves it itself.
   */
  readonly edge: string;
  /**
   * The host v1's AuthKit served its sign-in from: `https://signin.executor.sh` in production,
   * `signin.` under the stage's domain elsewhere. v2 answers it so that MCP clients holding
   * AuthKit's sign-in move to v2 (`notes/v1-shutdown.md`, "AuthKit").
   */
  readonly authKit: string;
  readonly domain: string;
  readonly zone: Option.Option<string>;
}

const RoleHostsDomain = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      try {
        return new URL(`https://mcp.${value}`).hostname === `mcp.${value}`;
      } catch {
        return false;
      }
    },
    { message: "EXECUTOR_ROLE_HOSTS_DOMAIN must be a hostname, such as localhost" },
  ),
);

export const roleHostsDomain = Effect.gen(function* () {
  if (Option.getOrUndefined(yield* stageName) === productionStage) {
    const domain = yield* configuredForkProductDomain;
    return Option.some({ domain, zone: Option.some(domain) });
  }
  const stage = yield* testStage;
  if (Option.isSome(stage))
    return Option.some({
      domain: `${stage.value.slug}.${stage.value.domain}`,
      zone: Option.some(stage.value.domain),
    });
  const configured = yield* Config.String("EXECUTOR_ROLE_HOSTS_DOMAIN").pipe(Config.option);
  if (Option.isNone(configured)) return Option.none();
  const domain = yield* Schema.decodeUnknownEffect(RoleHostsDomain)(configured.value);
  return Option.some({ domain, zone: Option.none<string>() });
});

export const roleHostsJobEnvironment = roleHostsDomain.pipe(
  Effect.map(
    Option.match({
      onNone: (): Record<string, string> => ({}),
      onSome: ({ domain }): Record<string, string> => ({ EXECUTOR_ROLE_HOSTS_DOMAIN: domain }),
    }),
  ),
);

const roleHostsAt = (deployment: string) =>
  Effect.gen(function* () {
    const roles = yield* roleHostsDomain;
    const stage = Option.getOrUndefined(yield* stageName);
    if (
      Option.isSome(roles) &&
      stage === productionStage &&
      new URL(deployment).hostname === roles.value.domain
    )
      return yield* Effect.die(
        new Error("BETTER_AUTH_URL must be a subdomain of EXECUTOR_FORK_PRODUCT_DOMAIN."),
      );
    return Option.map(roles, ({ domain, zone }): RoleHosts => {
      const { protocol, port, hostname } = new URL(deployment);
      const suffix = port === "" ? "" : `:${port}`;
      const at = (label: string) => `${protocol}//${label}.${domain}${suffix}`;
      return {
        origins: { app: at("app"), mcp: at("mcp"), api: at("api") },

        edge: hostname === domain ? at("edge") : `${protocol}//${domain}${suffix}`,
        authKit: at("signin"),
        domain,
        zone,
      };
    });
  });

export const cloudRoleHosts = Effect.flatMap(cloudOrigin, roleHostsAt);

export interface AccountCallbacks {
  readonly current: string;
  readonly previous: readonly string[];
}

const accountCallbacksFor = (deployment: string, roles: Option.Option<RoleHosts>) =>
  Option.map(roles, (r): AccountCallbacks => ({
    current: new URL("/api/oauth/callback", r.edge).href,
    previous: [new URL("/api/oauth/callback", deployment).href],
  }));

const resourceOriginsFor = (
  deployment: string,
  roles: Option.Option<RoleHosts>,
): ResourceOrigins => {
  if (Option.isNone(roles)) return singleResourceOrigin(deployment);
  const { mcp, api } = roles.value.origins;
  return { mcp: [mcp, deployment], api: [api, deployment], legacyMcp: roles.value.edge };
};

export const BrowserOrigin = Schema.Literals(["app", "deployment"]);
export type BrowserOrigin = typeof BrowserOrigin.Type;

export const browserOriginSetting = Config.Literals(
  BrowserOrigin.literals,
  "CLOUD_BROWSER_ORIGIN",
).pipe(Config.withDefault<BrowserOrigin>("app"));

export interface CloudHosts {
  readonly deployment: string;
  readonly browser: string;
  readonly roles: Option.Option<RoleHosts>;
  readonly site: string;
  readonly resourceOrigins: ResourceOrigins;
  readonly issuer: string;
  readonly gitOrigins: readonly [string, ...string[]];
  readonly passkey: { readonly rpId: string; readonly origin: string };
  readonly accountCallbacks: Option.Option<AccountCallbacks>;
  readonly sharedCookieDomain: Option.Option<string>;
}

export const cloudHostsAt = (deployment: string) =>
  Effect.gen(function* () {
    const roles = yield* roleHostsAt(deployment);
    const browserOrigin = yield* browserOriginSetting;
    const browser = Option.match(roles, {
      onNone: () => deployment,
      onSome: (r) => (browserOrigin === "app" ? r.origins.app : deployment),
    });
    return {
      deployment,
      browser,
      roles,
      site: Option.match(roles, { onNone: () => deployment, onSome: (r) => r.edge }),
      resourceOrigins: resourceOriginsFor(deployment, roles),
      issuer: `${Option.match(roles, { onNone: () => deployment, onSome: (r) => r.edge })}/api/auth`,
      gitOrigins: Option.match(roles, {
        onNone: () => [deployment] as const,
        onSome: (r) => [r.edge, deployment] as const,
      }),
      passkey: Option.match(roles, {
        onNone: () => ({ rpId: new URL(deployment).hostname, origin: deployment }),
        onSome: (r) => ({
          rpId: isLoopbackHostname(r.domain) ? new URL(browser).hostname : r.domain,
          origin: browser,
        }),
      }),
      accountCallbacks: accountCallbacksFor(deployment, roles),
      sharedCookieDomain: Option.flatMap(roles, (r) =>
        isLoopbackHostname(r.domain) ? Option.none() : Option.some(r.domain),
      ),
    } satisfies CloudHosts;
  });

export const cloudHosts = Effect.flatMap(cloudOrigin, cloudHostsAt);

export const cloudApiOrigin = Effect.map(cloudHosts, (hosts) =>
  Option.match(hosts.roles, { onNone: () => hosts.deployment, onSome: (r) => r.origins.api }),
);

export const resourceOriginsAt = (deployment: string) =>
  Effect.map(cloudHostsAt(deployment), (hosts) => hosts.resourceOrigins);

export const cloudResourceOrigins = Effect.map(cloudHosts, (hosts) => hosts.resourceOrigins);

export const authRateLimitSwitchBindings = Effect.gen(function* () {
  return { AUTH_RATE_LIMIT_SWITCH: (yield* AlchemyContext).dev };
});

export const cloudAuthRateLimit = (localRuntime: boolean) =>
  Effect.gen(function* () {
    const configured = yield* Config.Boolean("TEST_STAGE_AUTH_RATE_LIMIT").pipe(Config.option);
    if (Option.getOrUndefined(yield* stageName) === productionStage) return true;
    const stage = yield* testStage;
    if (Option.isSome(stage))
      return stage.value.slug.startsWith("e2e-") ? Option.getOrElse(configured, () => false) : true;
    if (!localRuntime || !isLoopbackHostname(new URL(yield* cloudOrigin).hostname)) return true;
    return Option.getOrElse(configured, () => true);
  });
