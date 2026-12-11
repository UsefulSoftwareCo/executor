import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AppAddress, AppId, AppNotFound, StorageError } from "@executor-js/sdk/core";
import {
  prefixedPath,
  RecordsAccessDenied,
  tenantFields,
  type RecordsPrefix,
} from "./records-api.ts";

export const AppSetupNeeded = Schema.Struct({
  app: AppId,
  message: Schema.String,
  settings: Schema.Array(Schema.String),
});

export const AppHostFacts = Schema.Struct({
  format: Schema.Literals(["today", "next"]).annotate({
    description: "next: an app built with apps 2 or later, run by the app host.",
  }),
  deployedAt: Schema.NullOr(Schema.String),
  needsSetup: Schema.NullOr(AppSetupNeeded),
  databaseFull: Schema.NullOr(
    Schema.Struct({
      bytes: Schema.Number,
      limit: Schema.Number,
      at: Schema.String,
      message: Schema.String,
    }),
  ).annotate({
    description:
      "Set when the app's database reached the host's limit: Executor stopped the app, and the message says what to do.",
  }),
  address: Schema.optionalKey(AppAddress).annotate({
    description:
      "For an app built with apps 2 or later: its own address, and whether it answers yet. pending while the address is being prepared; wait for ready before sending anyone there.",
  }),
});

export const appHostGroup = <P extends RecordsPrefix>(prefix: P) => {
  const tenant = { fields: tenantFields(prefix) };
  return HttpApiGroup.make("appHost")
    .add(
      HttpApiEndpoint.get("facts", prefixedPath("/apps/:app/host"), {
        params: Schema.Struct({ ...tenant.fields, app: AppId }),
        success: AppHostFacts,
        error: [StorageError, AppNotFound, RecordsAccessDenied],
      }).annotate(
        OpenApi.Description,
        "How an app runs: built with apps 2 or later (next) or today's format, when it was deployed, and the settings it waits for.",
      ),
    )
    .add(
      HttpApiEndpoint.get("platform", prefixedPath("/apps-platform"), {
        params: Schema.Struct(tenant.fields),
        success: Schema.Struct({ appsPlatform: Schema.Literal(true) }),
      }).annotate(
        OpenApi.Description,
        "Answers when apps built with apps 2 or later are on for this organisation. Where they are not, the address is not found.",
      ),
    )
    .add(
      HttpApiEndpoint.get("setup", prefixedPath("/apps-host/setup"), {
        params: Schema.Struct(tenant.fields),
        success: Schema.Struct({ apps: Schema.Array(AppSetupNeeded) }),
        error: [StorageError, RecordsAccessDenied],
      }).annotate(
        OpenApi.Description,
        "The apps you can see that are deployed but wait for a setting before they start.",
      ),
    )
    .prefix(prefix);
};

export const AppHostApi = HttpApi.make("app-host").add(appHostGroup("/api"));
