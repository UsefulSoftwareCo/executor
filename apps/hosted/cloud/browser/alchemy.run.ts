import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { Tenant } from "@executor-js/browser/policy";

export default Alchemy.Stack(
  "executor-browser",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    if ((yield* Stage) !== "shared") return yield* Effect.die(new Error("Use the shared stage."));
    const url = new URL(yield* Config.NonEmptyString("EXECUTOR_BROWSER_URL"));
    const watcherOrigin = yield* Config.String("EXECUTOR_WATCHER_ORIGIN").pipe(Config.option);
    if (Option.isSome(watcherOrigin)) {
      const address = new URL(watcherOrigin.value);
      if (
        address.protocol !== "https:" ||
        address.origin !== watcherOrigin.value ||
        address.origin === url.origin
      )
        return yield* Effect.die(
          new Error("Set EXECUTOR_WATCHER_ORIGIN to the Executor HTTPS API origin."),
        );
    }
    const key = yield* Config.Redacted("BROWSER_SNAPSHOT_KEY");
    const relay = yield* Config.Redacted("EXECUTOR_BROWSER_SECRET");
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.href !== url.origin + "/mcp" ||
      !/^[a-f0-9]{64}$/u.test(Redacted.value(key)) ||
      Redacted.value(relay).trim().length < 32 ||
      Redacted.value(relay) === Redacted.value(key)
    )
      return yield* Effect.die(new Error("Invalid browser endpoint or secrets."));
    const turnHost = Option.getOrUndefined(
      yield* Config.NonEmptyString("BROWSER_TURN_HOST").pipe(Config.option),
    );
    const turnSecret = Option.getOrUndefined(
      yield* Config.Redacted("BROWSER_TURN_SECRET").pipe(Config.option),
    );
    if (
      (turnHost === undefined) !== (turnSecret === undefined) ||
      (turnHost && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(turnHost)) ||
      (turnSecret && Redacted.value(turnSecret).length < 32)
    )
      return yield* Effect.die(
        new Error("Configure the TURN hostname and shared secret together."),
      );
    const snapshots = yield* Cloudflare.R2.Bucket("Snapshots", {
      name: "executor-browser-snapshots",
      forceDestroy: false,
    }).pipe(retain());
    const tenants = yield* Config.Redacted("BROWSER_TENANTS").pipe(Config.option);
    if (
      Option.isSome(tenants) &&
      Option.isNone(
        Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Tenant)))(
          Redacted.value(tenants.value),
        ),
      )
    )
      return yield* Effect.die(new Error("Invalid BROWSER_TENANTS."));
    const browse = Cloudflare.Container("browse", {
      schedulingPolicy: "durable_object",
      context: "../../../../packages/browser",
      dockerfile: "Dockerfile",
    });
    yield* Cloudflare.Worker("Browser", {
      name: "executor-browser",
      main: "./worker.ts",
      compatibility: { date: "2026-12-01", flags: ["global_fetch_strictly_public"] },
      workersDev: false,
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, invocationLogs: true, persist: true },
      },
      domain: url.hostname,
      env: {
        BROWSERS: Cloudflare.DurableObject("OrganizationBrowser", { containers: [browse] }),
        SNAPSHOTS: snapshots,
        BROWSER_ORIGIN: url.origin,
        ...(Option.isSome(watcherOrigin) ? { EXECUTOR_WATCHER_ORIGIN: watcherOrigin.value } : {}),
        ...(turnHost && turnSecret
          ? { BROWSER_TURN_HOST: turnHost, BROWSER_TURN_SECRET: turnSecret }
          : {}),
        BROWSER_SNAPSHOT_KEY: key,
        EXECUTOR_BROWSER_SECRET: relay,
        ...(Option.isSome(tenants) ? { BROWSER_TENANTS: tenants.value } : {}),
      },
    });
    return { origin: url.origin };
  }),
);
