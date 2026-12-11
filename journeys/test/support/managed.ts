import type { ApiDriver, ApiLeftOut } from "@executor-js/lab";
import { Option, Schema } from "effect";
import { leftOutItems } from "../../src/contracts/left-out.ts";

const ManagedApp = Schema.Struct({
  id: Schema.String,
  copiedFrom: Schema.Struct({
    reference: Schema.String,
    name: Schema.Literal("executor"),
    commit: Schema.Null,
  }),
  requirements: Schema.Struct({
    accounts: Schema.Struct({ service: Schema.Struct({ provider: Schema.String }) }),
  }),
});

const Account = Schema.Struct({
  provider: Schema.String,
  method: Schema.Literal("apiKey"),
  label: Schema.Literal("Your Executor access"),
});

const Link = Schema.Struct({ app: Schema.String });

const Inventory = Schema.Struct({ apps: Schema.Array(Schema.Unknown) });

const managedApp = (api: ApiDriver, item: unknown) =>
  Option.filter(
    Schema.decodeUnknownOption(ManagedApp)(item),
    (app) => app.copiedFrom.reference === `${api.url}/openapi.json`,
  );

const managedAppIn = (api: ApiDriver, answer: unknown) =>
  Option.flatMap(Schema.decodeUnknownOption(Inventory)(answer), (inventory) =>
    Option.firstSomeOf(inventory.apps.map((item) => managedApp(api, item))),
  );

export const managedAppLeftOut = (api: ApiDriver, at?: string): ApiLeftOut => ({
  ...leftOutItems["managed-app"],
  ...(at === undefined ? {} : { at }),
  matches: (item) => Option.isSome(managedApp(api, item)),
});

export const managedAccountLeftOut = (api: ApiDriver): ApiLeftOut => ({
  ...leftOutItems["managed-account"],
  at: "accounts",
  matches: (item, answer) =>
    Option.match(managedAppIn(api, answer), {
      onNone: () => false,
      onSome: (app) =>
        Option.exists(
          Schema.decodeUnknownOption(Account)(item),
          (account) => account.provider === app.requirements.accounts.service.provider,
        ),
    }),
});

export const managedLinkLeftOut = (api: ApiDriver, at: "links"): ApiLeftOut => ({
  ...leftOutItems["managed-link"],
  at,
  matches: (item, answer) =>
    Option.match(managedAppIn(api, answer), {
      onNone: () => false,
      onSome: (app) =>
        Option.exists(Schema.decodeUnknownOption(Link)(item), (link) => link.app === app.id),
    }),
});
