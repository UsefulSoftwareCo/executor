import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer, Schema } from "effect";
import {
  NamedOrganizationsList,
  namedOrganizationsSetting,
  parseNamedOrganizations,
} from "@executor-js/sdk/core";

const NamedOrganizationsVariable = Schema.Struct({
  [namedOrganizationsSetting]: Schema.optional(Schema.String),
});

export const namedOrganizationsLive = Layer.effect(
  NamedOrganizationsList,
  Effect.gen(function* () {
    const environment = yield* Cloudflare.WorkerEnvironment;
    const variable = yield* Schema.decodeUnknownEffect(NamedOrganizationsVariable)(environment);
    return yield* parseNamedOrganizations(variable[namedOrganizationsSetting] ?? "");
  }).pipe(Effect.orDie),
);
