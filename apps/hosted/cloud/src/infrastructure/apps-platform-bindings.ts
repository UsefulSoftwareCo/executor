import { Random } from "alchemy";
import * as Output from "alchemy/Output";
import { Effect, Redacted } from "effect";
import { namedOrganizationsSetting, type NamedOrganizations } from "@executor-js/sdk/core";
import { appsPlatformRoleSetting } from "./organization-route.ts";
import { appsSettingsKey } from "./apps-settings-key.ts";
import { AppDomainController } from "./app-domain-controller-worker.ts";
import { AppsControl } from "./apps-control-worker.ts";
import { AppsBuilder, AppsCapabilities, AppsHost, AppsPlatformBucket } from "./apps-platform.ts";

interface Bindable {
  readonly bind: (
    template: TemplateStringsArray,
    ...args: ReadonlyArray<unknown>
  ) => (binding: { readonly bindings: ReadonlyArray<unknown> }) => Effect.Effect<void>;
}

const bindable = (worker: unknown) => worker as Bindable;

export const bindAppsPlatform = (targets: {
  readonly controlPlane: ReadonlyArray<unknown>;
  readonly accounts: { readonly workerName: unknown };
  readonly pages: unknown;
  readonly addressStatus: ReadonlyArray<unknown>;
  readonly appsControl?: unknown;
}) =>
  Effect.gen(function* () {
    const host = yield* AppsHost;
    const builder = yield* AppsBuilder;
    const bucket = yield* AppsPlatformBucket;
    const auth = (yield* Random("AppsHostAuth", { bytes: 32 })).text;
    const settingsKey = Redacted.value(yield* appsSettingsKey.pipe(Effect.orDie));
    for (const target of targets.controlPlane) {
      const worker = bindable(target);
      yield* worker.bind`${host}`({
        bindings: [{ type: "service", name: "APPS_HOST", service: host.workerName }],
      });
      yield* worker.bind`${builder}`({
        bindings: [{ type: "service", name: "APPS_BUILDER", service: builder.workerName }],
      });
      yield* worker.bind`${bucket}`({
        bindings: [
          { type: "r2_bucket", name: "APPS_PLATFORM_STORE", bucketName: bucket.bucketName },
        ],
      });
      yield* worker.bind`AppsHostAuth`({
        bindings: [
          {
            type: "secret_text",
            name: "APPS_HOST_AUTH",
            text: auth.pipe(Output.map((value) => Redacted.value(value))),
          },
        ],
      });
      yield* worker.bind`AppsSettingsKey`({
        bindings: [
          {
            type: "secret_text",
            name: "APPS_SETTINGS_KEY",
            text: settingsKey,
          },
        ],
      });
    }
    const domains = yield* AppDomainController;
    for (const target of targets.addressStatus)
      yield* bindable(target).bind`AppDomainCoordinator`({
        bindings: [
          {
            type: "durable_object_namespace",
            name: "AppDomainCoordinator",
            className: "AppDomainCoordinator",
            scriptName: domains.workerName,
          },
        ],
      });
    if (targets.appsControl !== undefined)
      yield* bindable(targets.appsControl).bind`AppsSettingsKey`({
        bindings: [
          {
            type: "secret_text",
            name: "APPS_SETTINGS_KEY",
            text: settingsKey,
          },
        ],
      });
    const capabilities = bindable(yield* AppsCapabilities);
    yield* capabilities.bind`${targets.accounts}`({
      bindings: [{ type: "service", name: "APPS_ACCOUNTS", service: targets.accounts.workerName }],
    });
    yield* capabilities.bind`AppsHostAuth`({
      bindings: [
        {
          type: "secret_text",
          name: "APPS_HOST_AUTH",
          text: auth.pipe(Output.map((value) => Redacted.value(value))),
        },
      ],
    });
    if (targets.pages !== undefined) {
      const control = yield* AppsControl;
      yield* bindable(targets.pages).bind`${control}`({
        bindings: [{ type: "service", name: "APPS_CONTROL", service: control.workerName }],
      });
    }
  });

export const bindNamedOrganizations = (targets: {
  readonly named: NamedOrganizations & { readonly kind: "named" };
  readonly forwards: ReadonlyArray<{
    readonly front: unknown;
    readonly twin: { readonly workerName: unknown };
    readonly binding: string;
  }>;
  readonly sessions: ReadonlyArray<{
    readonly front: unknown;
    readonly twin: { readonly workerName: unknown };
    readonly binding: string;
    readonly className: string;
    readonly roles: { readonly front: unknown };
  }>;
  readonly listed: ReadonlyArray<unknown>;
}) =>
  Effect.gen(function* () {
    const list = targets.named.ids.join(",");
    const fronts = [
      ...targets.forwards.map((forward) => forward.front),
      ...targets.sessions.map((session) => session.roles.front),
    ];
    const twins = [
      ...targets.forwards.map((forward) => forward.twin),
      ...targets.sessions.map((session) => session.twin),
    ];
    for (const worker of [...fronts, ...twins, ...targets.listed])
      yield* bindable(worker).bind`NamedOrganizations`({
        bindings: [{ type: "plain_text", name: namedOrganizationsSetting, text: list }],
      });
    for (const [workers, role] of [
      [fronts, "front"],
      [twins, "twin"],
    ] as const)
      for (const worker of workers)
        yield* bindable(worker).bind`AppsPlatformRole`({
          bindings: [{ type: "plain_text", name: appsPlatformRoleSetting, text: role }],
        });
    for (const forward of targets.forwards)
      yield* bindable(forward.front).bind`${forward.twin}`({
        bindings: [{ type: "service", name: forward.binding, service: forward.twin.workerName }],
      });
    for (const session of targets.sessions)
      yield* bindable(session.front).bind`${session.twin}Sessions`({
        bindings: [
          {
            type: "durable_object_namespace",
            name: session.binding,
            className: session.className,
            scriptName: session.twin.workerName,
          },
        ],
      });
  });
