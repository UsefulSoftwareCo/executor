import { Data, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { settles } from "@executor-js/ui/hooks/settle";
import { DashboardClient } from "./api.ts";

export const onePasswordOffered = settles(
  DashboardClient.runtime.atom(
    Effect.flatMap(DashboardClient, (client) => client.onePassword.status()).pipe(
      Effect.map(({ available, usable }) =>
        available ? (usable ? ("usable" as const) : ("unpaired" as const)) : ("none" as const),
      ),
      Effect.orElseSucceed(() => "none" as const),
    ),
  ),
).pipe(
  Atom.map((result) => AsyncResult.getOrElse(result, () => "none" as const)),
  Atom.setIdleTTL("1 minute"),
);

export const onePasswordLoginsAtom = settles(
  DashboardClient.runtime.atom(
    Effect.flatMap(DashboardClient, (client) => client.onePassword.logins()),
  ),
);
export const onePasswordItemsAtom = Atom.family((connection: string) =>
  settles(
    DashboardClient.runtime.atom(
      Effect.flatMap(DashboardClient, (client) =>
        client.onePassword.items({ payload: { connection } }),
      ),
    ),
  ),
);
class ItemKey extends Data.Class<{
  readonly connection: string;
  readonly vault: string;
  readonly item: string;
}> {}
const fields = Atom.family((payload: ItemKey) =>
  settles(
    DashboardClient.runtime.atom(
      Effect.flatMap(DashboardClient, (client) => client.onePassword.fields({ payload })),
    ),
  ),
);
export const onePasswordFieldsAtom = (key: {
  readonly connection: string;
  readonly vault: string;
  readonly item: string;
}) => fields(new ItemKey(key));
export const addServiceAccountAtom = DashboardClient.mutation("onePassword", "addService");
export const removeServiceAccountAtom = DashboardClient.mutation("onePassword", "removeService");
