import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Schema } from "effect";
import type { StandIn } from "@executor-js/lab";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { vaultFiles } from "./vault.ts";

const Organization = Schema.NonEmptyString.pipe(Schema.brand("OrganizationId"));
const App = Schema.NonEmptyString.pipe(Schema.brand("app"));
const Tool = Schema.NonEmptyString.pipe(Schema.brand("ToolName"));

const signedIn = (person: HostedPerson) =>
  Effect.gen(function* () {
    if (person.host === undefined || person.organization === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    return {
      api: yield* person.host.api(HostedApi),
      organization: yield* Schema.decodeUnknownEffect(Organization)(person.organization.id),
    };
  });

export const deployVault = (
  person: HostedPerson,
  provider: StandIn,
  options: { readonly name?: string; readonly webhook?: boolean; readonly tokenBase?: string } = {},
) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    const release = yield* api.framework.release({ params: { organization } });
    const [first, ...rest] = Object.entries(vaultFiles(release.version, provider.url, options)).map(
      ([path, content]) => ({ path, content }),
    );
    if (first === undefined) return yield* Effect.die(new Error("Vault has no files"));
    const files = [first, ...rest] as const;
    return yield* api.apps.deploy({
      params: { organization },
      payload: { name: options.name ?? "Vault", files },
    });
  }).pipe(Effect.orDie);

export const callVault = (person: HostedPerson, app: string, tool: string) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    return yield* api.tools.call({
      params: { organization, app: yield* Schema.decodeUnknownEffect(App)(app) },
      payload: { tool: yield* Schema.decodeUnknownEffect(Tool)(tool), input: {} },
    });
  });

const SourceConfig = Schema.Record(Schema.NonEmptyString, Schema.Json);

export const configureVaultWebhooks = (person: HostedPerson, app: string, config: unknown) =>
  Effect.gen(function* () {
    const { api, organization } = yield* signedIn(person);
    const params = { organization, app: yield* Schema.decodeUnknownEffect(App)(app) };
    const [source] = yield* api.webhooks.sources({ params });
    if (source === undefined) return yield* Effect.die(new Error("Vault has no webhook source"));
    return yield* api.webhooks.configureSource({
      params: { ...params, account: source.account },
      payload: { config: yield* Schema.decodeUnknownEffect(SourceConfig)(config) },
    });
  }).pipe(Effect.orDie);
