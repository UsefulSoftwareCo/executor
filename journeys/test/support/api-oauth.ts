import type { ApiDriver, ApiLeftOut, ApiShaping } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import { leftOutItems } from "../../src/contracts/left-out.ts";
import { answers, decoded } from "./api-apps.ts";

const Named = Schema.Struct({ name: Schema.String });
const Service = Schema.Struct({ providers: Schema.Array(Named) });

const managedName = "Executor";
const isManagedService = (item: unknown) =>
  Option.exists(Schema.decodeUnknownOption(Service)(item), (service) =>
    service.providers.some((provider) => provider.name === managedName),
  );
const isManagedProvider = (item: unknown) =>
  Option.exists(
    Schema.decodeUnknownOption(Named)(item),
    (provider) => provider.name === managedName,
  );

export const managedServiceLeftOut: ReadonlyArray<ApiLeftOut> = [
  { ...leftOutItems["managed-app"], at: "services", matches: isManagedService },
  { ...leftOutItems["managed-app"], at: "unresolved", matches: isManagedProvider },
];

export const clientShaping: ApiShaping = {
  leftOut: managedServiceLeftOut,
  opaqueIds: [
    {
      field: "creator",
      because:
        "it is the id of the Executor user who registered the client, which the instance mints",
    },
  ],
};

const Started = Schema.Struct({
  connection: Schema.optional(Schema.String),
  id: Schema.String,
  redirectUri: Schema.String,
});
const Directory = Schema.Struct({
  services: Schema.Array(Schema.Struct({ issuer: Schema.String, providers: Schema.Array(Named) })),
});

export const startConnection = (api: ApiDriver, app: string) =>
  Effect.gen(function* () {
    const created = yield* api.request(
      "POST",
      `${api.base}/apps/${app}/accounts/user/vault/connections`,
      {
        body: {},
        redacted: [{ field: "url", because: "it carries the connection form's one-time token" }],
      },
    );
    yield* answers(created, 200);
    return yield* decoded(created, Started);
  });

export const vaultIssuer = (api: ApiDriver) =>
  Effect.gen(function* () {
    const listed = yield* api.request("GET", `${api.base}/oauth-clients`, clientShaping);
    yield* answers(listed, 200);
    const directory = yield* decoded(listed, Directory);
    return (
      directory.services.find((service) => service.providers.some((p) => p.name === "Vault"))
        ?.issuer ?? "missing"
    );
  });
