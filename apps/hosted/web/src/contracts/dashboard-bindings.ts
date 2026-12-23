import type { CustomAppInput } from "@executor-js/catalog/contracts";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { providerDisplayName, accountNeeds, type AppId } from "@executor-js/sdk";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import { providerDisplayUrl, type InstallApp } from "@executor-js/ui/contracts/dashboard";
import { HostedClient, catalogAtom } from "./api.ts";
import { inventoryAtom } from "./organization.ts";
import { acknowledgeApp } from "./apps.ts";
import { toolsAtom } from "./tools.ts";

export const dashboardAtoms = Atom.family((organization: OrganizationReference) => ({
  inventory: Atom.map(
    inventoryAtom(organization),
    AsyncResult.map((data) => {
      const providers = new Map(
        data.apps.flatMap((app) =>
          accountNeeds(app).map((need) => [need.provider, need.definition] as const),
        ),
      );
      return {
        ...data,
        accounts: data.accounts.map((account) => {
          const definition = providers.get(account.provider);
          return {
            ...account,
            ...(definition
              ? {
                  providerName: providerDisplayName(definition),
                  providerUrl: providerDisplayUrl(definition),
                  browser: definition.browser !== undefined,
                }
              : {}),
          };
        }),
      };
    }),
  ),
  catalog: catalogAtom,
  tools: Atom.family((app: AppId) =>
    Atom.map(
      toolsAtom({ organization, app }),
      AsyncResult.map((page) => page.items),
    ),
  ),
  install: Atom.family((_entry: string) =>
    HostedClient.runtime.fn((input: InstallApp, get) =>
      Effect.flatMap(HostedClient, (client) =>
        client.apps.install({ params: { organization }, payload: input }),
      ).pipe(Effect.tap((saved) => Effect.sync(() => acknowledgeApp(get, organization, saved)))),
    ),
  ),
  importCustom: HostedClient.runtime.fn((input: CustomAppInput, get) =>
    Effect.flatMap(HostedClient, (client) =>
      client.apps.importCustom({ params: { organization }, payload: { source: input } }),
    ).pipe(Effect.tap((saved) => Effect.sync(() => acknowledgeApp(get, organization, saved)))),
  ),
}));
