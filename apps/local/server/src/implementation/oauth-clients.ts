import {
  OAuthAutomaticClient,
  OAuthClientReference,
  type AccountConnection,
  type AccountId,
  type Executor,
  type OAuthClientChoice,
  type OAuthClientSelection,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";

type OfferedSubjectAccounts =
  | "none"
  | { readonly except: ReadonlyArray<AccountId>; readonly reconnect?: AccountId | undefined };

export const connectOptions = (
  executor: Executor,
  input: Parameters<Executor["accountConnections"]["oauthSetup"]>[0],
  subjectAccounts: OfferedSubjectAccounts,
) =>
  Effect.gen(function* () {
    const setup = yield* executor.accountConnections.oauthSetup(input);
    if (setup.grant === "client_credentials") return { ...setup, clients: [] };
    const stored = (yield* executor.oauthClients.list({
      owner: input.owner,
      issuer: setup.issuer,
    })).filter((client) => client.source === "manual");
    if (setup.grant === "authorization_code") return { ...setup, clients: stored };
    const clients = stored.filter((client) => client.hasSecret);
    if (subjectAccounts === "none") return { ...setup, clients };
    const options = yield* executor.accounts.subjectAccountOptions({
      owner: input.owner,
      field: setup.subjectTokenField,
      reconnect: subjectAccounts.reconnect,
    });
    return {
      ...setup,
      clients,
      subjectAccounts: options.filter((option) => !subjectAccounts.except.includes(option.id)),
    };
  });

export const connectionClient = (
  connection: AccountConnection,
  input: { readonly method: string; readonly client?: OAuthClientSelection | undefined },
) =>
  Effect.sync((): OAuthClientChoice | undefined => {
    const selected = input.client;
    if (
      selected === undefined ||
      Schema.is(OAuthAutomaticClient)(selected) ||
      Schema.is(OAuthClientReference)(selected)
    )
      return selected;
    const method = Object.hasOwn(connection.provider.definition.auth, input.method)
      ? connection.provider.definition.auth[input.method]
      : undefined;
    const machine = method?.type === "oauth2" && method.grant === "client_credentials";
    return { ...selected, ...(machine ? {} : { save: true }) };
  });
