import { hydrated } from "@executor-js/ui/contracts/http";
import { acknowledge, acknowledgedQuery } from "@executor-js/ui/contracts/mutations";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { CloudClient } from "./billing.ts";

export const publisherAtom = Atom.family((organization: OrganizationReference) =>
  acknowledgedQuery(
    CloudClient.query("appManagement", "publisher", hydrated({ params: { organization } })).pipe(
      revalidated,
      settles,
    ),
  ),
);

export const claimPublisherDomainAtom = Atom.family((organization: OrganizationReference) =>
  CloudClient.runtime.fn((domain: string, get) =>
    Effect.flatMap(CloudClient, (client) =>
      client.appManagement.claimPublisherDomain({ params: { organization }, payload: { domain } }),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() => acknowledge(get, publisherAtom(organization), () => saved)),
      ),
    ),
  ),
);

export const removePublisherDomainAtom = Atom.family((organization: OrganizationReference) =>
  CloudClient.runtime.fn((_: void, get) =>
    Effect.flatMap(CloudClient, (client) =>
      client.appManagement.removePublisherDomain({ params: { organization } }),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() => acknowledge(get, publisherAtom(organization), () => saved)),
      ),
    ),
  ),
);
