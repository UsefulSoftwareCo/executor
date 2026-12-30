import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { Atom } from "effect/reactivity";
import { Effect } from "effect";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import type { Group, GroupInput, GroupId } from "@executor-js/hosted-server/groups";
import { acknowledge, acknowledgedQuery, upsert } from "@executor-js/ui/contracts/mutations";
import { HostedClient } from "./api.ts";

export const groupsAtom = Atom.family((organization: OrganizationReference) =>
  HostedClient.query("groups", "list", hydrated({ params: { organization } })).pipe(
    revalidated,
    settles,
    acknowledgedQuery,
  ),
);
type Save = {
  readonly input: typeof GroupInput.Type;
  readonly existing: Pick<Group, "id" | "revision"> | null;
};
export const saveGroupAtom = Atom.family((organization: OrganizationReference) =>
  HostedClient.runtime.fn((input: Save, get) =>
    Effect.flatMap(HostedClient, (client) =>
      input.existing === null
        ? client.groups.create({ params: { organization }, payload: input.input })
        : client.groups.update({
            params: { organization, group: input.existing.id },
            payload: { ...input.input, revision: input.existing.revision },
          }),
    ).pipe(
      Effect.tap((saved) =>
        Effect.sync(() =>
          acknowledge(get, groupsAtom(organization), (current) => ({
            ...current,
            groups: upsert(current.groups, saved),
          })),
        ),
      ),
    ),
  ),
);
export const removeGroupAtom = Atom.family((organization: OrganizationReference) =>
  HostedClient.runtime.fn((group: Pick<Group, "id" | "revision">, get) =>
    Effect.flatMap(HostedClient, (client) =>
      client.groups.remove({
        params: { organization, group: group.id },
        payload: { revision: group.revision },
      }),
    ).pipe(
      Effect.tap((removed: { readonly id: GroupId }) =>
        Effect.sync(() =>
          acknowledge(get, groupsAtom(organization), (current) => ({
            ...current,
            groups: current.groups.filter((item) => item.id !== removed.id),
          })),
        ),
      ),
    ),
  ),
);
