import * as Command from "alchemy/Command";
import * as Output from "alchemy/Output";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Stage } from "alchemy/Stage";
import { Config, Effect, Option, Redacted } from "effect";
import { desktopReleaseRepository } from "@executor-js/ui/contracts/desktop-download";
import { DeployBundlesUnusable, prebuiltSite } from "./deploy-bundles.ts";
import { chatGptSettings } from "../implementation/chatgpt-sign-in.ts";
import { postHogSettings } from "./posthog.ts";
import { cloudReleaseNotesInput } from "./release-notes.ts";
import { sentrySettings } from "./sentry.ts";
import { cloudHosts, cloudHostsAt } from "./stage.ts";

export const cloudSite = Effect.gen(function* () {
  const analytics = yield* postHogSettings;
  const sentry = yield* sentrySettings;
  const environment = (yield* AlchemyContext).dev ? {} : { EXECUTOR_ENVIRONMENT: yield* Stage };
  const sharedOrigin = (yield* AlchemyContext).dev
    ? yield* Config.String("CLOUD_DEV_SITE_ORIGIN").pipe(Config.option, Effect.orDie)
    : Option.none<string>();
  const hosts = yield* Option.match(sharedOrigin, {
    onNone: () => cloudHosts,
    onSome: cloudHostsAt,
  }).pipe(Effect.orDie);
  const releaseRepository = yield* Config.String("EXECUTOR_RELEASE_REPOSITORY").pipe(
    Config.withDefault(desktopReleaseRepository),
  );
  const env = {
    ...analytics.build,
    ...sentry.build,
    ...environment,
    EXECUTOR_SITE_ORIGIN: Option.match(hosts.roles, {
      onNone: () => hosts.deployment,
      onSome: (roles) => roles.edge,
    }),
    EXECUTOR_APP_ORIGIN: hosts.browser,
    EXECUTOR_MCP_ORIGIN: hosts.resourceOrigins.mcp[0],
    EXECUTOR_API_ORIGIN: Option.match(hosts.roles, {
      onNone: () => hosts.deployment,
      onSome: (roles) => roles.origins.api,
    }),
    PUBLIC_EXECUTOR_COOKIE_DOMAIN: Option.getOrElse(hosts.sharedCookieDomain, () => ""),
    VITE_CHATGPT_SIGN_IN: String(Option.isSome(yield* chatGptSettings.pipe(Effect.orDie))),
    VITE_EXECUTOR_RELEASE_REPOSITORY: releaseRepository,
  };
  const prebuilt = yield* prebuiltSite;
  if (Option.isNone(prebuilt)) {
    const notes = yield* cloudReleaseNotesInput.pipe(Effect.orDie);
    return yield* Command.Build("Site", {
      cwd: "../../..",
      command: "bun run hosted:cloud:site:build",
      outdir: "apps/hosted/cloud/.generated/site",
      env: {
        ...env,
        ...Option.match(notes, {
          onNone: () => ({}),
          onSome: (json) => ({ [releaseNotesSetting]: json }),
        }),
      },
    });
  }
  const differing = settingsDiffer(siteSettings(env), prebuilt.value.settings);
  if (differing.length > 0)
    return yield* Effect.die(
      new DeployBundlesUnusable({
        message: `The prebuilt site was built with different settings (${differing.join(", ")}). Build the deploy bundles again for this stage.`,
      }),
    );
  return {
    outdir: Output.asOutput(prebuilt.value.directory),
    hash: { output: Output.asOutput<string | undefined>(prebuilt.value.hash) },
  };
});

export const siteSettings = (env: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(env).flatMap(([name, value]): Array<[string, string]> =>
      typeof value === "string"
        ? [[name, value]]
        : Redacted.isRedacted(value)
          ? [[name, String(Redacted.value(value))]]
          : Output.isOutput(value)
            ? [[name, outputSetting]]
            : [],
    ),
  );

export const outputSetting = "<output of another stack>";

export const releaseNotesSetting = "EXECUTOR_CLOUD_RELEASE_NOTES";

export const settingsDiffer = (
  expected: Readonly<Record<string, string>>,
  built: Readonly<Record<string, string>>,
) =>
  [...new Set([...Object.keys(expected), ...Object.keys(built)])]
    .filter((name) => name !== releaseNotesSetting)
    .filter((name) =>
      expected[name] === outputSetting ? built[name] === undefined : expected[name] !== built[name],
    )
    .toSorted();
