import { Random } from "alchemy";
import * as Output from "alchemy/Output";
import { Effect, Redacted } from "effect";
import { AppDomainController } from "./app-domain-controller-worker.ts";
import { AppsControl } from "./apps-control-worker.ts";
import {
  AppsBuilder,
  AppsCapabilities,
  AppsHost,
  AppsPlatformBucket,
  recheckAfterForTestSetting,
  recoveryHoldForTest,
} from "./apps-platform.ts";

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
    const settingsKey = (yield* Random("AppsSettingsKey", { bytes: 32 })).text;
    const recoveryHold = yield* Effect.orDie(recoveryHoldForTest);
    const recheckAfter = yield* Effect.orDie(recheckAfterForTestSetting);
    for (const target of targets.controlPlane) {
      const worker = bindable(target);
      if (recoveryHold !== undefined)
        yield* worker.bind`RecoveryHoldForTest`({
          bindings: [
            { type: "plain_text", name: "RECOVERY_HOLD_FOR_TEST_MS", text: String(recoveryHold) },
          ],
        });
      if (recheckAfter !== undefined)
        yield* worker.bind`RecheckAfterForTest`({
          bindings: [
            { type: "plain_text", name: "RECHECK_AFTER_FOR_TEST_MS", text: String(recheckAfter) },
          ],
        });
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
            text: settingsKey.pipe(Output.map((value) => Redacted.value(value))),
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
    if (targets.appsControl !== undefined && recheckAfter !== undefined)
      yield* bindable(targets.appsControl).bind`RecheckAfterForTest`({
        bindings: [
          { type: "plain_text", name: "RECHECK_AFTER_FOR_TEST_MS", text: String(recheckAfter) },
        ],
      });
    if (targets.appsControl !== undefined)
      yield* bindable(targets.appsControl).bind`AppsSettingsKey`({
        bindings: [
          {
            type: "secret_text",
            name: "APPS_SETTINGS_KEY",
            text: settingsKey.pipe(Output.map((value) => Redacted.value(value))),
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
