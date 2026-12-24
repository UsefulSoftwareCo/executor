import { expect } from "@effect/vitest";
import { OrganizationSlug } from "@executor-js/hosted-server/organization";
import { property, tests } from "@executor-js/lab";
import { AppSlug } from "@executor-js/sdk/core";
import { ConfigProvider, Effect, Schema } from "effect";
import { selfHostAppAddresses } from "../src/implementation/app-addresses.ts";
import declarations from "./app-host-format.verifies.ts";

const nested = "https://crm.acme.apps.test";
const refused = "SelfHostSettingInvalid: EXECUTOR_APP_UI_HOST_FORMAT must be nested or flat.";
const expected = {
  unset: nested,
  "": nested,
  nested,
  flat: "https://crm--acme.apps.test",
  FLAT: refused,
  "{app}-{org}": refused,
} as const;
const Setting = Schema.Literals(["unset", "nested", "flat", "FLAT", "{app}-{org}", ""]);

tests(declarations, {
  "follows-the-setting": property(
    { setting: Setting },
    ({ setting }, context) =>
      Effect.gen(function* () {
        context.reached(setting);
        const address = selfHostAppAddresses("https://executor.example.test").pipe(
          Effect.flatMap((addresses) =>
            addresses.origin({ slug: AppSlug.make("crm") }, OrganizationSlug.make("acme")),
          ),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({
              EXECUTOR_APP_UI_BASE_URL: "https://apps.test",
              ...(setting === "unset" ? {} : { EXECUTOR_APP_UI_HOST_FORMAT: setting }),
            }),
          ),
        );
        const outcome = yield* address.pipe(
          Effect.match({
            onSuccess: String,
            onFailure: (error) => `${error._tag}: ${error.message}`,
          }),
        );
        expect(outcome).toBe(expected[setting]);
      }),
    { seed: 20261224, runs: 60, mustReach: [...Setting.literals] },
  ),
});
